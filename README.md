# makefun-png-squeeze-2

[![Bounty](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![Rank](https://make.fun/badge/png-squeeze-01-run-20261127/renimarisca/makefun-png-squeeze-2/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![Reward](https://make.fun/badge/png-squeeze-01-run-20261127/renimarisca/makefun-png-squeeze-2/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

A lossless PNG optimizer for the [png-squeeze-01-run-20261127](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127) bounty on make.fun.

## What it does

`main.ts` is a single-file, stdlib-only Node program (no dependencies, no native addons) that recompresses 1280×720 RGBA screenshots losslessly — every pixel bit-exact, including the RGB of fully transparent pixels. For each image it:

- decodes the PNG and analyses it (opaque/grey, colour histogram, transparent-key test with a rescan that rejects the key if any opaque pixel shares its RGB),
- builds every plausible colour-type form (palette, grey, grey+alpha, RGB, RGB+transparent-key, RGBA),
- picks per-row PNG filters with fixed, adjacent-pairs and brute-force (compressed-size) searches,
- screens candidates at zlib level 6 and finalises the best two at level 9 (memLevel 7/8, default and filtered strategies).

## Results

Practice-set mean **710.56 / 1000** (total score 710,562; 8/8 answered, all outputs bit-exact). Deterministic: two runs produce byte-identical output. Fixed work budget only — no clock reads, no randomness — sized to fit the 60 s wall budget on the grader's dedicated 1 CPU.

See `docs/design.md` for the full design and verification notes.

## Run

```sh
node main.ts   # reads /input/<id>/image.png, writes /output/<id>/image.png
```
