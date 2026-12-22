#!/usr/bin/env node
// Builds the drum kits for orOS Studio's Pocket (POCKET-1) from code: every
// sound is synthesized here (oscillators, noise, filters, envelopes), so the
// kits are our own work, CC0 1.0, with no recordings of anyone else's.
// The same seed gives the same samples, so a rebuild is byte for byte the
// same WAV before encoding. Each kit is a pack: instrument.sfz on General
// MIDI drum keys (36 kick, 38 snare, 42 closed hat… so a pattern plays on
// any kit), one MP3 per sound (LAME V2, 44.1 kHz mono), LICENSE.txt.
// Writes packs/kit-*/ and the kits' entries in packs/index.json, with
// "drums": the name of each key in English and Greek for the pads.
//   node tools/build-kits.js            (needs ffmpeg on the PATH)
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const cp = require("child_process");

const SR = 44100;
const ROOT = path.join(__dirname, "..", "packs");

// ---- small DSP kit ----------------------------------------------------
function rng(seed) {                      // mulberry32: same seed, same noise
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const buf = (sec) => new Float64Array(Math.max(1, Math.round(sec * SR)));
function noise(n, seed) { const r = rng(seed), o = new Float64Array(n); for (let i = 0; i < n; i++) o[i] = r() * 2 - 1; return o; }
// RBJ biquad, applied in place
function biquad(x, type, f, q) {
  const w = 2 * Math.PI * Math.min(f, SR * 0.45) / SR, c = Math.cos(w), s = Math.sin(w), al = s / (2 * (q || 0.707));
  let b0, b1, b2, a0 = 1 + al, a1 = -2 * c, a2 = 1 - al;
  if (type === "lp") { b0 = (1 - c) / 2; b1 = 1 - c; b2 = (1 - c) / 2; }
  else if (type === "hp") { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = (1 + c) / 2; }
  else { b0 = al; b1 = 0; b2 = -al; }                       // bp, peak gain = q
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const y = (b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = y; x[i] = y;
  }
  return x;
}
// exponential decay to -60 dB in t seconds, after attack a
function env(n, a, t) {
  const o = new Float64Array(n), an = Math.max(1, Math.round(a * SR)), k = Math.log(1000) / (t * SR);
  for (let i = 0; i < n; i++) o[i] = i < an ? i / an : Math.exp(-(i - an) * k);
  return o;
}
const mul = (x, e) => { for (let i = 0; i < x.length; i++) x[i] *= e[i]; return x; };
function mix(n, parts) { const o = new Float64Array(n); parts.forEach(([x, g]) => { for (let i = 0; i < n && i < x.length; i++) o[i] += x[i] * g; }); return o; }
// sine whose pitch falls from f0 to f1 with time constant tc
function sweep(n, f0, f1, tc, phase) {
  const o = new Float64Array(n); let p = phase || 0;
  for (let i = 0; i < n; i++) { const f = f1 + (f0 - f1) * Math.exp(-i / (tc * SR)); p += 2 * Math.PI * f / SR; o[i] = Math.sin(p); }
  return o;
}
function squares(n, freqs) {                // the six-square metal of a classic hat
  const o = new Float64Array(n);
  freqs.forEach((f) => { let p = 0; for (let i = 0; i < n; i++) { p += f / SR; o[i] += (p % 1) < 0.5 ? 1 : -1; } });
  return o;
}
function partials(n, list) {                // [freq, gain, decay]
  const o = new Float64Array(n);
  list.forEach(([f, g, d]) => { const k = Math.log(1000) / (d * SR); for (let i = 0; i < n; i++) o[i] += g * Math.sin(2 * Math.PI * f * i / SR) * Math.exp(-i * k); });
  return o;
}
const drive = (x, amt) => { const k = Math.tanh(amt); for (let i = 0; i < x.length; i++) x[i] = Math.tanh(x[i] * amt) / k; return x; };
function crush(x, bits, hold) {             // lo-fi: fewer bits, sample-and-hold
  const q = Math.pow(2, bits - 1); let h = 0;
  for (let i = 0; i < x.length; i++) { if (i % hold === 0) h = Math.round(x[i] * q) / q; x[i] = h; }
  return x;
}
function delayed(x, sec) { const d = Math.round(sec * SR), o = new Float64Array(x.length + d); o.set(x, d); return o; }

// ---- the sounds -------------------------------------------------------
const METAL = [205.3, 304.4, 369.6, 522.7, 540, 800];
const S = {
  kick(o) {
    const n = buf(o.len).length;
    const body = mul(sweep(n, o.f0, o.f1, o.tc), env(n, 0.001, o.dec));
    const click = mul(biquad(noise(n, o.seed), "hp", 2000), env(n, 0.0005, 0.012));
    const x = mix(n, [[body, 1], [click, o.click || 0.25]]);
    return o.drive ? drive(x, o.drive) : x;
  },
  snare(o) {
    const n = buf(o.len).length;
    const tone = mul(mix(n, [[sweep(n, o.tone * 1.4, o.tone, 0.01), 0.7], [sweep(n, o.tone * 2.2, o.tone * 1.6, 0.01), 0.3]]), env(n, 0.001, o.tdec));
    const sn = mul(biquad(biquad(noise(n, o.seed), "hp", o.hp || 1200), "lp", o.lp || 9000), env(n, 0.001, o.ndec));
    return mix(n, [[tone, o.tg || 0.6], [sn, 1]]);
  },
  clap(o) {
    const n = buf(o.len).length, nz = biquad(noise(n, o.seed), "bp", o.f || 1200, 1.2);
    const e = new Float64Array(n);
    [0, 0.011, 0.022].forEach((t) => { const s = Math.round(t * SR), k = Math.log(1000) / (0.012 * SR); for (let i = s; i < n; i++) e[i] = Math.max(e[i], Math.exp(-(i - s) * k)); });
    const tail = env(n, 0.03, o.dec);
    for (let i = 0; i < n; i++) e[i] = Math.max(e[i], 0.6 * tail[i] * (i > 0.03 * SR ? 1 : 0));
    return mul(nz, e);
  },
  hat(o) {
    const n = buf(o.len).length;
    const m = biquad(biquad(squares(n, METAL.map((f) => f * (o.tune || 1))), "bp", 10000, 0.9), "hp", o.hp || 7000);
    const nz = biquad(noise(n, o.seed), "hp", 8000);
    return mul(mix(n, [[m, 1], [nz, o.noise || 0.3]]), env(n, 0.0008, o.dec));
  },
  tom(o) {
    const n = buf(o.len).length;
    const body = mul(sweep(n, o.f * 1.5, o.f, 0.05), env(n, 0.001, o.dec));
    const hit = mul(biquad(noise(n, o.seed), "bp", o.f * 4, 1), env(n, 0.001, 0.03));
    return mix(n, [[body, 1], [hit, 0.25]]);
  },
  rim(o) {
    const n = buf(o.len).length;
    return mix(n, [[mul(partials(n, [[1720, 1, 0.03], [480, 0.6, 0.04], [3400, 0.3, 0.02]]), env(n, 0.0003, 0.05)), 1], [mul(biquad(noise(n, o.seed), "hp", 3000), env(n, 0.0003, 0.008)), 0.4]]);
  },
  cymbal(o) {
    const n = buf(o.len).length;
    const m = biquad(squares(n, METAL.map((f) => f * (o.tune || 1))), "hp", o.hp || 4000);
    const nz = biquad(noise(n, o.seed), "hp", o.hp || 4000);
    const bell = o.bell ? partials(n, [[o.bell, 1, o.dec * 0.6], [o.bell * 2.76, 0.5, o.dec * 0.4]]) : new Float64Array(n);
    return mul(mix(n, [[m, 0.5], [nz, o.noise || 0.6], [bell, 0.4]]), env(n, 0.002, o.dec));
  },
  shaker(o) {
    const n = buf(o.len).length;
    return mul(biquad(noise(n, o.seed), "hp", 5000), env(n, o.att || 0.015, o.dec));
  },
  // hand drum stroke: membrane modes + a noise slap
  drum(o) {
    const n = buf(o.len).length, modes = [[1, 1], [1.59, 0.45], [2.14, 0.3], [2.65, 0.2]];
    const m = partials(n, modes.map(([r, g]) => [o.f * r, g, o.dec / r]));
    const bend = mul(sweep(n, o.f * 1.12, o.f, 0.02), env(n, 0.001, o.dec));
    const slap = mul(biquad(noise(n, o.seed), "bp", o.slapF || 2500, 1.4), env(n, 0.0005, o.slapDec || 0.02));
    return mix(n, [[m, o.ring || 0.5], [bend, o.low || 0.8], [slap, o.slap || 0.3]]);
  },
  jingles(o) {                              // frame drum zils
    const n = buf(o.len).length, r = rng(o.seed), out = new Float64Array(n);
    for (let j = 0; j < 8; j++) {
      const off = Math.round(r() * 0.012 * SR), f = 4200 + r() * 3800;
      const p = partials(n - off, [[f, 1, o.dec], [f * 1.47, 0.6, o.dec * 0.7], [f * 2.09, 0.3, o.dec * 0.5]]);
      for (let i = 0; i < p.length; i++) out[i + off] += p[i] * 0.2;
    }
    const nz = mul(biquad(noise(n, o.seed + 1), "hp", 6000), env(n, 0.001, o.dec * 0.6));
    const skin = o.skin ? mul(sweep(n, o.skin * 1.2, o.skin, 0.02), env(n, 0.001, 0.25)) : new Float64Array(n);
    return mix(n, [[out, 1], [nz, 0.35], [skin, 0.7]]);
  },
  bell(o) {                                 // finger cymbals
    const n = buf(o.len).length;
    return mul(partials(n, [[o.f, 1, o.dec], [o.f * 2.32, 0.5, o.dec * 0.7], [o.f * 4.1, 0.25, o.dec * 0.5]]), env(n, 0.0005, o.dec * 1.2));
  }
};

// ---- the kits ---------------------------------------------------------
// [key, sound, options, level dB, names {en, el}]
const N = (en, el) => ({ en, el });
const GM = {
  36: N("Kick", "Μπότα"), 37: N("Rim", "Rim"), 38: N("Snare", "Ταμπούρο"), 39: N("Clap", "Παλαμάκια"),
  41: N("Low tom", "Χαμηλό τομ"), 42: N("Closed hat", "Κλειστό hi-hat"), 45: N("Mid tom", "Μεσαίο τομ"),
  46: N("Open hat", "Ανοιχτό hi-hat"), 48: N("High tom", "Ψηλό τομ"), 49: N("Crash", "Crash"),
  51: N("Ride", "Ride"), 70: N("Shaker", "Shaker")
};
function standard(seed, k) {               // the twelve GM keys, shaped by k
  return [
    [36, "kick", Object.assign({ len: 1.2, f0: 160, f1: 50, tc: 0.03, dec: 0.8, seed }, k.kick), 0],
    [37, "rim", Object.assign({ len: 0.12, seed: seed + 1 }, k.rim), -6],
    [38, "snare", Object.assign({ len: 0.5, tone: 185, tdec: 0.12, ndec: 0.22, seed: seed + 2 }, k.snare), -2],
    [39, "clap", Object.assign({ len: 0.6, dec: 0.3, seed: seed + 3 }, k.clap), -3],
    [41, "tom", Object.assign({ len: 0.9, f: 95, dec: 0.6, seed: seed + 4 }, k.tom), -4],
    [42, "hat", Object.assign({ len: 0.15, dec: 0.06, seed: seed + 5 }, k.chh), -10],
    [45, "tom", Object.assign({ len: 0.8, f: 135, dec: 0.5, seed: seed + 6 }, k.tom2), -4],
    [46, "hat", Object.assign({ len: 0.9, dec: 0.45, seed: seed + 7 }, k.ohh), -11],
    [48, "tom", Object.assign({ len: 0.7, f: 185, dec: 0.4, seed: seed + 8 }, k.tom3), -4],
    [49, "cymbal", Object.assign({ len: 2.4, dec: 1.8, seed: seed + 9 }, k.crash), -12],
    [51, "cymbal", Object.assign({ len: 2.0, dec: 1.4, hp: 3000, noise: 0.25, bell: 620, tune: 0.8, seed: seed + 10 }, k.ride), -14],
    [70, "shaker", Object.assign({ len: 0.2, dec: 0.08, seed: seed + 11 }, k.shaker), -12]
  ].map((r) => r.concat([GM[r[0]]]));
}
const KITS = [
  { id: "kit-boom", name: "Boom Kit", el: "Kit Boom", desc: "Deep, long kick and classic analogue-style hats",
    sounds: standard(100, { kick: { len: 1.6, f0: 140, f1: 46, tc: 0.04, dec: 1.2, click: 0.15 }, snare: { tone: 175, ndec: 0.18 } }) },
  { id: "kit-trap", name: "Trap Kit", el: "Kit Trap", desc: "Long, gritty sub kick, tight snare and crisp hats",
    sounds: standard(200, { kick: { len: 2.2, f0: 120, f1: 41, tc: 0.05, dec: 1.8, drive: 2.2, click: 0.1 }, snare: { tone: 200, tdec: 0.08, ndec: 0.16, hp: 1800 }, chh: { dec: 0.035, tune: 1.12 }, ohh: { dec: 0.3, tune: 1.12 }, clap: { f: 1500, dec: 0.22 } }) },
  { id: "kit-lofi", name: "Lo-fi Kit", el: "Kit Lo-fi", desc: "Soft, dusty, low-bit drums", lofi: true,
    sounds: standard(300, { kick: { len: 0.8, f0: 130, f1: 55, tc: 0.025, dec: 0.45, click: 0.05 }, snare: { tone: 170, ndec: 0.2, lp: 5000 }, chh: { dec: 0.05, hp: 5000, noise: 0.15 }, ohh: { dec: 0.35, hp: 5000 }, crash: { hp: 2500 } }) },
  { id: "kit-house", name: "House Kit", el: "Kit House", desc: "Punchy short kick, bright clap and open hats",
    sounds: standard(400, { kick: { len: 0.6, f0: 200, f1: 52, tc: 0.018, dec: 0.38, click: 0.35, drive: 1.4 }, clap: { f: 1100, dec: 0.4 }, snare: { tone: 210, tdec: 0.06 }, ohh: { dec: 0.28 } }) },
  { id: "kit-greek", name: "Greek Percussion", el: "Ελληνικά κρουστά", desc: "Toumbeleki, daouli, def and zilia, synthesized",
    sounds: [
      [36, "drum", { len: 0.9, f: 62, dec: 0.6, low: 1, ring: 0.3, slap: 0.15, slapF: 900, seed: 500 }, 0, N("Daouli boom", "Νταούλι (μπάσο)")],
      [37, "drum", { len: 0.25, f: 420, dec: 0.08, low: 0.2, ring: 0.6, slap: 0.8, slapF: 3200, slapDec: 0.015, seed: 501 }, -5, N("Daouli stick", "Νταούλι (βέργα)")],
      [38, "drum", { len: 0.7, f: 95, dec: 0.45, low: 0.9, ring: 0.5, slap: 0.2, slapF: 1500, seed: 502 }, -1, N("Doum", "Τουμπελέκι ντουμ")],
      [39, "drum", { len: 0.3, f: 640, dec: 0.12, low: 0.1, ring: 0.9, slap: 0.5, slapF: 3800, slapDec: 0.012, seed: 503 }, -4, N("Tek", "Τουμπελέκι τεκ")],
      [40, "drum", { len: 0.25, f: 520, dec: 0.08, low: 0.1, ring: 0.6, slap: 0.4, slapF: 3000, slapDec: 0.01, seed: 504 }, -8, N("Ka", "Τουμπελέκι κα")],
      [41, "drum", { len: 0.3, f: 300, dec: 0.06, low: 0.2, ring: 0.3, slap: 1, slapF: 2200, slapDec: 0.04, seed: 505 }, -4, N("Slap", "Τουμπελέκι slap")],
      [42, "jingles", { len: 0.5, dec: 0.25, seed: 506 }, -10, N("Def jingles", "Ντέφι (ζίλια)")],
      [43, "jingles", { len: 0.6, dec: 0.3, skin: 140, seed: 507 }, -6, N("Def hit", "Ντέφι (χτύπημα)")],
      [44, "bell", { len: 2.2, f: 2350, dec: 1.4 }, -14, N("Zilia", "Ζίλια δαχτύλων")],
      [45, "shaker", { len: 0.25, dec: 0.1, att: 0.02, seed: 508 }, -12, N("Shaker", "Shaker")],
      [46, "drum", { len: 0.8, f: 78, dec: 0.5, low: 1, ring: 0.4, slap: 0.35, slapF: 1200, seed: 509 }, -2, N("Daouli open", "Νταούλι (ανοιχτό)")],
      [47, "rim", { len: 0.12, seed: 510 }, -8, N("Wood", "Ξύλο")]
    ] }
];

// ---- write ------------------------------------------------------------
function wav(x) {                           // 16-bit mono PCM
  const b = Buffer.alloc(44 + x.length * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + x.length * 2, 4); b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(SR, 24);
  b.writeUInt32LE(SR * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(x.length * 2, 40);
  for (let i = 0; i < x.length; i++) b.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(x[i] * 32767))), 44 + i * 2);
  return b;
}
function finish(x, lofi) {
  if (lofi) { biquad(x, "lp", 6500); crush(x, 9, 2); biquad(x, "lp", 7000); }
  let pk = 0; for (let i = 0; i < x.length; i++) pk = Math.max(pk, Math.abs(x[i]));
  const g = pk ? 0.891 / pk : 0;            // -1 dBFS
  const fade = Math.min(x.length, Math.round(0.01 * SR));
  for (let i = 0; i < x.length; i++) x[i] *= g * (i >= x.length - fade ? (x.length - i) / fade : 1);
  // trim the silent tail (below -66 dB) and keep 5 ms
  let end = x.length; while (end > 1 && Math.abs(x[end - 1]) < 0.0005) end--;
  return x.subarray(0, Math.min(x.length, end + Math.round(0.005 * SR)));
}
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

const CC0 = fs.readFileSync(path.join(ROOT, "vsco-percussion", "LICENSE.txt"), "utf8");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kits-"));
const idx = JSON.parse(fs.readFileSync(path.join(ROOT, "index.json"), "utf8"));
KITS.forEach((kit) => {
  const dir = path.join(ROOT, kit.id);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const lines = [
    "// " + kit.name + " (koulaxizis/oros-sounds, tools/build-kits.js): every sound synthesized in code.",
    "// Our own work, CC0 1.0. General MIDI drum keys.",
    "<global>", "ampeg_attack=0.0005 amp_veltrack=80"
  ];
  const drums = {};
  kit.sounds.forEach(([key, kind, o, db, nm]) => {
    const x = finish(S[kind](o), kit.lofi);
    const f = key + "-" + slug(nm.en) + ".mp3", w = path.join(tmp, kit.id + "-" + key + ".wav");
    fs.writeFileSync(w, wav(x));
    cp.execFileSync("ffmpeg", ["-v", "error", "-y", "-i", w, "-codec:a", "libmp3lame", "-q:a", "2", "-ac", "1", "-ar", String(SR), "-map_metadata", "-1", "-id3v2_version", "0", "-write_xing", "1", path.join(dir, f)]);
    lines.push("<region> sample=" + f + " lokey=" + key + " hikey=" + key + " pitch_keycenter=" + key + " lovel=0 hivel=127 volume=" + db + " ampeg_release=" + Math.min(2, (x.length / SR)).toFixed(2));
    drums[key] = nm;
  });
  const text = lines.join("\n") + "\n";
  fs.writeFileSync(path.join(dir, "instrument.sfz"), text);
  fs.writeFileSync(path.join(dir, "LICENSE.txt"), kit.name + ": synthesized by koulaxizis/oros-sounds (tools/build-kits.js), no recordings.\n\n" + CC0);
  const files = fs.readdirSync(dir).filter((f) => /\.mp3$/.test(f));
  const keys = Object.keys(drums).map(Number);
  const entry = {
    id: kit.id, name: kit.name, names: { el: kit.el }, category: "Drum kits", kind: "drums", lic: "cc0",
    by: "orOS (synthesized, tools/build-kits.js)", url: "https://github.com/koulaxizis/oros-sounds",
    sfz: "instrument.sfz", files: files.length,
    bytes: files.reduce((n, f) => n + fs.statSync(path.join(dir, f)).size, 0) + Buffer.byteLength(text),
    keys: [Math.min.apply(null, keys), Math.max.apply(null, keys)], layers: 1, desc: kit.desc, drums
  };
  const at = idx.packs.findIndex((p) => p.id === kit.id);
  if (at >= 0) idx.packs[at] = entry; else idx.packs.push(entry);
  console.log(kit.id + ": " + files.length + " sounds, " + (entry.bytes / 1e3).toFixed(0) + " KB");
});
fs.rmSync(tmp, { recursive: true, force: true });
fs.writeFileSync(path.join(ROOT, "index.json"), JSON.stringify(idx, null, 1) + "\n");
