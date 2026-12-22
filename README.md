# orOS sounds

Free instrument and loop packs for [orOS Studio](https://useoros.online). Studio
downloads a pack the first time a track uses it and keeps it on the device;
nothing here is built into orOS.

Served from GitHub Pages: `https://koulaxizis.github.io/oros-sounds/packs/`.

## Packs

`packs/index.json` lists every pack: id, name, category, licence (`lic`),
author (`by`), the source (`url`), size and the built-in Studio sound of the
same kind (`kind`, played by an older Studio or while the pack downloads).
A pack is a folder with `instrument.sfz` (the subset Studio plays, see
`studio/sfz.js` in koulaxizis/oros), its samples and `LICENSE.txt`.

| Source | Licence | Packs |
|---|---|---|
| [VS Chamber Orchestra: Community Edition](https://github.com/sgossner/VSCO-2-CE) (Versilian Studios; Sam Gossner, Simon Dalzell; sample cutting Elan Hickler/Soundemote) | CC0 1.0 | `vsco-*` (14) |
| [Salamander Grand Piano V3](https://archive.org/details/SalamanderGrandPianoV3) (Alexander Holm; SFZ by kinwie, [sfzinstruments](https://github.com/sfzinstruments/SalamanderGrandPiano)), changed: 4 of 16 velocity layers, no release noises, trimmed, MP3 | CC BY 3.0 | `salamander-grand-piano` |
| Synthesized by orOS (`tools/build-kits.js`, no samples from elsewhere): drum kits Boom, Trap, Lo-fi, House and Greek percussion (daouli, toumbeleki, def, zilia), 12 sounds each on General MIDI keys, names per key in EN and EL (`drums`) | CC0 1.0 | `kit-*` (5) |

`samples/index.json` lists single sounds (hits, swells, rolls) in groups;
Studio adds one as an audio clip with its licence card filled in.

| Source | Licence | Sounds |
|---|---|---|
| VS Chamber Orchestra: Community Edition (percussion) | CC0 1.0 | 34 in `samples/` |

`ui/index.json` lists the interface sound packs orOS plays for taps,
switches and opening and closing apps and panels (Settings › Sound ›
Interface sounds, off by default): `pebble`, `keys` and `crystal`, five short
sounds each (`tap`, `on`, `off`, `open`, `close`), a few KB in all. orOS
keeps the chosen pack on the device after the first download.

| Source | Licence | Sounds |
|---|---|---|
| VS Chamber Orchestra: Community Edition (percussion, upright piano), from this repository's own `packs/` | CC0 1.0 | 15 in `ui/` |

Only sources without grey areas go here: CC0, public domain, or CC BY with
the credit carried in the pack. Studio lists the pack in the song's credits
on Export.

## Building

Packs are built, never edited by hand:

```
node tools/build-vsco.js <VSCO-2-CE checkout> <folder with its .sfz files>
node tools/build-salamander.js <SalamanderGrandPiano checkout>
node tools/build-samples.js <VSCO-2-CE checkout>
node tools/build-ui.js            # from packs/, needs ffmpeg
node tools/build-kits.js          # synthesizes the kit-* drum kits, needs ffmpeg
node tools/check.js
```

The builder keeps at most two velocity layers (the louder ones) and the first
round robin, trims leading silence, cuts long tails with a fade and encodes
MP3 (LAME V2, 44.1 kHz), so a whole instrument is a few MB. `tools/check.js`
checks the index, the files, and that every note and velocity in a pack's
range plays exactly one region.

## Licence

The tools are MIT (see `LICENSE`). Each pack carries its own licence in
`LICENSE.txt`; the VSCO 2 CE samples are CC0 1.0.
