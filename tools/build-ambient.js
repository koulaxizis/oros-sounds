#!/usr/bin/env node
// Builds ambient/: real recordings for the orOS Sound Mixer (MIX-M2). The
// Mixer plays one instead of the synthesized sound of the same id when the
// person turns «Real recordings» on; it is fetched once, kept in the Cache
// Storage "oros-sounds" and then plays offline.
//
//   node tools/build-ambient.js            # every sound in tools/ambient.json
//   node tools/build-ambient.js rain owl   # only these
//   node tools/build-ambient.js --src DIR  # originals already downloaded into
//                                          # DIR under their Commons names
//                                          # (the licence is still checked)
//
// Sources are Wikimedia Commons files only, and only files whose Commons
// page says CC0 1.0 or public domain (checked through the Commons API at
// build time, never typed by hand). tools/ambient.json names, per Mixer
// channel id, the Commons file, the part to use (start, length in s) and
// optionally a level trim in dB. Each sound: that part, turned into a
// seamless loop (the last XFADE s are mixed into the start), loudness set
// to LUFS, stereo MP3 44.1 kHz 96 kb/s. ambient/index.json lists them with
// the file's title, author, licence and Commons page; ambient/LICENSE.txt
// credits each one. Needs ffmpeg on the PATH and network access to
// commons.wikimedia.org and upload.wikimedia.org.
"use strict";
const fs = require("fs");
const path = require("path");
const cp = require("child_process");
const os = require("os");

const ROOT = path.join(__dirname, "..");
const OUT = path.join(ROOT, "ambient");
const LIST = JSON.parse(fs.readFileSync(path.join(__dirname, "ambient.json"), "utf8"));
const UA = "oros-sounds-builder/1.0 (https://github.com/koulaxizis/oros-sounds)";
const XFADE = 3;          // s mixed from the end into the start
const LUFS = -24;
const MAX_BYTES = 6e6;    // the Mixer refuses bigger files

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(url, binary) {
  for (let i = 0; i < 20; i++) {             // Commons answers 429 to busy shared addresses
    const r = await fetch(url, { headers: { "User-Agent": UA } });
    if (r.status === 429 || r.status === 503) { await sleep(15000); continue; }
    if (!r.ok) throw new Error(url + ": http " + r.status);
    return binary ? Buffer.from(await r.arrayBuffer()) : r.json();
  }
  throw new Error(url + ": still busy");
}
function strip(html) {
  return String(html || "").replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
}
// The file's URL, licence and author as Commons states them.
async function info(file) {
  const q = new URLSearchParams({ action: "query", format: "json", titles: "File:" + file, prop: "imageinfo",
    iiprop: "url|size|extmetadata", iiextmetadatafilter: "LicenseShortName|Artist|ObjectName|Credit" });
  const d = await get("https://commons.wikimedia.org/w/api.php?" + q);
  const pg = Object.values(d.query.pages)[0];
  if (!pg || !pg.imageinfo) throw new Error(file + ": not on Commons");
  const ii = pg.imageinfo[0], em = ii.extmetadata || {};
  const short = strip(em.LicenseShortName && em.LicenseShortName.value);
  const lic = /^cc0/i.test(short) ? "CC0 1.0" : /public domain|^pd/i.test(short) ? "Public domain" : "";
  if (!lic) throw new Error(file + ": licence is " + JSON.stringify(short) + ", not CC0 or public domain");
  return { url: ii.url, lic, by: strip(em.Artist && em.Artist.value).slice(0, 120) || "Unknown",
    title: strip(em.ObjectName && em.ObjectName.value).slice(0, 120) || file.replace(/\.[a-z0-9]+$/i, ""),
    src: "https://commons.wikimedia.org/wiki/File:" + encodeURIComponent(file.replace(/ /g, "_")).replace(/%2C/g, ",") };
}
function ff(args) {
  const r = cp.spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y"].concat(args), { encoding: "utf8" });
  if (r.status !== 0) throw new Error("ffmpeg: " + r.stderr);
  return r;
}
// part [start, start+len+XFADE) → a loop of len s whose end runs into its start
function build(srcFile, dst, x) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "amb-"));
  const a = path.join(tmp, "a.wav");
  ff(["-ss", String(x.start || 0), "-t", String(x.len + XFADE), "-i", srcFile, "-ac", "2", "-ar", "44100", a]);
  const L = x.len, F = XFADE;
  // body = [F, L+F) with its last F s replaced by (tail fading out + head fading in)
  ff(["-i", a, "-filter_complex",
    `[0:a]asplit=3[h][b][t];` +
    `[h]atrim=0:${F},asetpts=N/SR/TB,afade=t=in:d=${F}[hd];` +
    `[t]atrim=${L}:${L + F},asetpts=N/SR/TB,afade=t=out:d=${F}[td];` +
    `[hd][td]amix=inputs=2:normalize=0[x];` +
    `[b]atrim=${F}:${L},asetpts=N/SR/TB[bd];` +
    `[bd][x]concat=n=2:v=0:a=1,loudnorm=I=${LUFS}:TP=-2:LRA=11,volume=${x.db || 0}dB[o]`,
    "-map", "[o]", "-ar", "44100", "-c:a", "libmp3lame", "-b:a", "96k", dst]);
  fs.rmSync(tmp, { recursive: true, force: true });
}

(async () => {
  const args = process.argv.slice(2), si = args.indexOf("--src");
  const srcDir = si >= 0 ? args.splice(si, 2)[1] : "";
  const only = args;
  fs.mkdirSync(OUT, { recursive: true });
  const idxPath = path.join(OUT, "index.json");
  const old = fs.existsSync(idxPath) ? JSON.parse(fs.readFileSync(idxPath, "utf8")).sounds : [];
  const out = [];
  for (const x of LIST.sounds) {
    if (only.length && only.indexOf(x.id) < 0) { const o = old.find((s) => s.id === x.id); if (o) out.push(o); continue; }
    const meta = await info(x.file);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "amb-src-"));
    const src = path.join(tmp, "src" + path.extname(x.file).toLowerCase());
    const local = srcDir && path.join(srcDir, x.file);
    if (local && fs.existsSync(local)) fs.copyFileSync(local, src);
    else fs.writeFileSync(src, await get(meta.url, true));
    const file = x.id + ".mp3", dst = path.join(OUT, file);
    build(src, dst, x);
    fs.rmSync(tmp, { recursive: true, force: true });
    const bytes = fs.statSync(dst).size;
    if (bytes > MAX_BYTES) throw new Error(x.id + ": " + bytes + " bytes");
    out.push({ id: x.id, file, bytes, sec: x.len, lic: meta.lic, by: meta.by, title: meta.title, src: meta.src, g: x.g || 1 });
    console.log(x.id, bytes, meta.lic, meta.by);
    await sleep(3000);
  }
  out.sort((a, b) => (a.id < b.id ? -1 : 1));
  fs.writeFileSync(idxPath, JSON.stringify({ ver: 1, sounds: out }, null, 1) + "\n");
  const lic = ["Real recordings for the orOS Sound Mixer, from Wikimedia Commons.",
    "Each one is CC0 1.0 or in the public domain, as its Commons page states;",
    "cut, looped, loudness-matched and encoded as MP3 by tools/build-ambient.js.", ""]
    .concat(out.map((s) => `${s.file}: "${s.title}" by ${s.by}, ${s.lic}, ${s.src}`));
  fs.writeFileSync(path.join(OUT, "LICENSE.txt"), lic.join("\n") + "\n");
})().catch((e) => { console.error(e.message || e); process.exit(1); });
