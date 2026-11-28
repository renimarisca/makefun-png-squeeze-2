# PNG Squeeze rebuild — design (account 2, @reni)

Competition: `png-squeeze-01-run-20261127` — $100, 50 paid places, deadline
Sun 29 Nov 2026 12:00 WIB (2026-11-29T05:00:00Z). Target: rank 200 or below
(8,953 submissions at last count). Account 1's entry scored mean 703.8/1000
on the practice set; this rebuild must beat it.

Kit (fresh download 28 Nov 2026, verified against kit.json file list):
`~/workspace/makefun-kit/png-squeeze-kit-account2/png-squeeze-01-run-20261127-kit/`
Work dir: `~/workspace/makefun-png-v2-account2/`
This doc is phase 1 (design). Phase 2 implements `main.ts` from it. No code
from account 1's build was read or copied; nothing here is pasted from the
kit's reference or scale sources — all descriptions are in my own words,
from the rules plus standard PNG/deflate knowledge plus my own bench
measurements on the practice set (scripts in `/tmp/bench*.mjs`, `/tmp/analyse.mjs`).

## 1. The I/O contract and the gates (confirmed in RULES.txt)

- Input: 8 instances `i001`–`i008`, each `/input/<id>/image.png`, a
  1280x720 RGBA 8-bit screenshot stored as an unfiltered, stored-block PNG
  (~3,687,468 bytes each). Output: `/output/<id>/image.png`, at most
  4,194,304 bytes, directory created by the program. Instance themes cycle
  by position — flat (at most 256 colours), rich colour, transparent
  background, grey — two of each per set of 8. The scored set is drawn
  after the deadline from drand quicknet round 34375212, so it cannot be
  seen in advance; the design must generalise, not overfit the practice 8.
- Lossless, bit-exact: every channel of every pixel, including the RGB of
  fully transparent pixels. A single differing pixel earns 0 for that
  instance. A file the checker cannot read, or of another size, leaves the
  instance **unanswered** (0 points); any unanswered instance drops the
  entry below every passing entry and forfeits any reward.
- Checker accepts ONLY: bit depth 8, not interlaced, colour type 0 (grey),
  2 (RGB), 3 (palette), 4 (grey+alpha), 6 (RGBA); chunks ONLY IHDR, PLTE
  (type 3 only), tRNS, IDAT, IEND, each CRC correct; IDAT data one zlib
  stream. Anything else (ancillary chunks, gamma/profile/text, bit depth
  1/2/4, interlace, broken CRC, palette index past the palette) = unanswered.
  Multiple IDAT chunks are legal but pointless — use exactly one IDAT.
- Scoring per instance: `points = 1000 * (floor - bytes) / (floor - target)`,
  clamped 0–1000, where `floor = 2 * scale_bytes`, `target = scale_bytes / 2`
  (scale = the kit's scale compressor: palette + colour-type reduction,
  fixed/adaptive filters short of brute force, smallest by zlib level 6).
  So bytes = scale earns 666.67, bytes = 0.8x scale earns 800,
  bytes = 0.5x scale earns 1000. Total score = 1000 x mean of the 8
  instances' points (0–1,000,000). A reward additionally needs a score
  strictly above the house baseline (fixed-paeth 1.0.0: RGBA, every row
  Paeth, zlib level 9, no colour-type reduction, no palette). Ranking:
  score desc, then smaller repo size, then earlier receipt.
- Runtime: `node /bot/main.ts` on Node 22 (erasable TypeScript only; plain
  JS is fine), no network, 1 CPU, 512 MB, 64 processes, ONE wall budget of
  60 seconds for the whole set of 8 (7.5 s each on average). Past the wall
  = timeout = zero on everything. Executed TWICE; outputs must match
  byte-for-byte or the entry is unranked. NEVER read the wall clock;
  budget by fixed work, not by time. Must not read files outside
  `/bot`, `/input`, `/output`, `/tmp`, or the environment as a source of
  variation. No native addons, nothing installed at run time: Node
  built-ins + committed source only.
- Repo total size <= 1 MiB (1,048,576 bytes), all files counted. Everything
  the program runs must be in the repo at the submitted commit.
- Practice-set scale sizes (from `practice/reference/manifest.json`):
  i001 flat 13,547; i002 rich 55,063; i003 alpha 107,892; i004 grey 110,521;
  i005 flat 18,669; i006 rich 185,295; i007 alpha 64,285; i008 grey 26,807.
  The kit's reference compressor (optimal-parsing deflate in the manner of
  zopfli) earns ~760–790 per instance; oxipng 9.1.5 `-o max -Z --nb` earns
  ~790–800. Those numbers are the horizon, not the promise (see §4).
- Transcripts: this competition makes them optional — RULES.txt states
  "no transcript gate runs" and `competition.yaml` has
  `transcripts_required: false`. (The generic makefun submission skill's
  30%-authored-lines / transcript-gate advice does not apply here; its
  applicable parts — learn first, grade locally, fuzz, keep the repo clean,
  owner file at submit — still do.)

## 2. What the practice set actually looks like (measured, not assumed)

Decoded all 8 practice inputs with a throwaway script (own code):

| id | theme | unique RGBA colours | opaque | grey | notes |
|----|-------|--------------------|--------|------|-------|
| i001 | flat | 23 | yes | no | 168/720 rows single-colour |
| i002 | rich | 1,590 | yes | no | |
| i003 | alpha | 47,535 | no | no | partial alpha with soft edges; exactly 1 fully-transparent RGB value |
| i004 | grey | 232 | yes | yes | grey but high-entropy layout (see §3.1) |
| i005 | flat | 20 | yes | no | |
| i006 | rich | 133,248 | yes | no | hardest instance (scale 185 KB) |
| i007 | alpha | 300 | no | no | partial alpha with soft edges (low alpha values observed); 1 fully-transparent RGB value |
| i008 | grey | 195 | yes | yes | |

Lessons: (a) flat images are palette-trivial; (b) alpha images carry
many distinct alpha values, so no single transparent-colour key applies
to them in practice — but the scored set may differ, so the key check
must still be implemented; (c) grey does NOT imply palette wins —
i004's palette form is ~171 KB while its grey channel form is ~106 KB,
because the grey values are scattered, so palette indices are
high-entropy while the grey rows filter well. Never assume a form wins;
screen every plausible form by actual compressed bytes.

## 3. Optimizer pipeline

One pass per image, single-threaded, fixed candidate counts. No clock,
no randomness, no environment reads. Stages:

### 3.1 Decode + analyse (once per image)

- Parse PNG chunks (verify signature; collect IDAT; inflate with
  `node:zlib` `inflateSync`; unfilter rows for all five filter types;
  support colour types 0/2/3/4/6 on input even though inputs are stated
  type 6 — defensive, costs nothing). Reject nothing silently: if decode
  fails, fall back (§3.6) rather than crashing the set.
- Single scan over RGBA (3,686,400 bytes) computing: `opaque` (all
  alpha 255), `grey` (R==G==B everywhere), colour histogram as a
  `Map` keyed by packed RGBA with first-appearance order, and the
  transparent-key test: the set of RGB values of fully transparent
  pixels, and whether every non-transparent pixel is opaque. If exactly
  one fully-transparent RGB value exists AND every other pixel is opaque,
  the image is a key *candidate* — but the key is accepted ONLY after a
  second rescan confirms that NO opaque pixel shares that RGB value.
  If any opaque pixel has the same RGB, the key is invalidated
  (`transKey = -1`): a tRNS key makes EVERY pixel with that RGB
  transparent on decode, so those opaque pixels would wrongly become
  transparent (this was a real bug, caught by fuzz case c08 where an
  opaque grey pixel of value 77 shared the transparent pixels' RGB).
  Only a key that survives the rescan lets the image drop its alpha
  channel and use a tRNS key instead (grey: colour type 0 + 2-byte
  tRNS; colour: type 2 + 6-byte tRNS). The same rescan-validated key
  is used by both the grey branch (type 0 + tRNS) and the colour
  branch (type 2 + tRNS) in §3.2 — neither branch may use the
  candidate key without the rescan.
  Record also whether a grey image has partial alpha (then type 4).
- Keep at most: RGBA buffer (3.7 MB), one samples buffer per live form,
  a few filtered buffers. Peak well under 512 MB.

### 3.2 Candidate forms (colour-type reduction)

Build every form that can plausibly win; each form = {colourType, bpp,
samples, PLTE bytes, tRNS bytes, chunk overhead}:

1. **Palette (type 3, bpp 1)** if unique colours <= 256. Two orderings:
   count-descending (most frequent first) and luminance order. Put
   entries with alpha < 255 first, sorted by alpha ascending, so the
   tRNS chunk is short (tRNS may be shorter than PLTE; entries past it
   are opaque). Palette entry RGB preserves fully-transparent pixels'
   colours exactly. NOTE: palette is NOT assumed to beat the channel
   form — see i004 above.
2. **Channel form** (bpp 1/2/3/4): grey+opaque -> type 0; grey+partial
   alpha -> type 4; grey+transparent-key -> type 0 + tRNS; colour+opaque
   -> type 2; colour+partial alpha -> type 6; colour+transparent-key ->
   type 2 + tRNS. Always built, even when a palette exists (insurance
   for gradient/scattered cases like i004; screened cheaply first, full
   pairs/brute search only under the §3.3 20% rule when a palette is
   present).
3. Bit depth stays 8 in every form. No 1/2/4-bit palettes, no interlace,
   no ancillary chunks, ever.

### 3.3 Per-row filter selection

Filters are the standard five (0 None, 1 Sub, 2 Up, 3 Average, 4 Paeth),
chosen per row, independently per form. Candidates per form:

- **Fixed filters** {0, 1, 2, 4}. Fixed filter 3 (Average) is omitted
  as a standalone candidate — rows where Average wins are found by the
  pairs/brute searches below, which trial all five filters per row, and
  the kit's own scale screen likewise never tries fixed 3. JS cost
  ~5–40 ms per full-image filtering.
- **Pairs heuristic**: per row, try all five filters, pick the one with
  fewest distinct adjacent byte pairs in the filtered row. Cost
  ~270–320 ms per image. On practice it about ties brute force on rich
  images (i006: pairs 183,208 B vs brute 183,609 B at zlib L9/m8) and
  loses on others (i002: 55,924 vs 54,444) — so try both, keep by bytes.
- **Brute force (compressed-size cost)**: per row, try all five filters;
  cost of a trial = size of `deflateSync` of that one row (filter byte +
  filtered bytes) at level 4, memLevel 9, with the preceding 32 KiB of
  already-chosen filtered bytes as the dictionary (first row: no
  dictionary). This mirrors the kit scale's own brute-force cost model
  and is the strongest known per-row selector. Cost ~540–1,500 ms per
  image (3,600 small deflate calls). Brute runs at most twice per image:
  on the channel form, and additionally on the grey palette form when
  the image is grey (i004-class: palette+brute was competitive there).
  It never runs on a non-grey palette form, where filter 0 almost
  always wins and brute is wasted time.
- **Conditional search on the channel form when a palette exists.**
  When the image is palette-eligible and NOT grey, the channel form is
  normally a 10x loser, so running pairs+brute on it would burn ~1.3 s
  for nothing. Rule (fixed, deterministic, no clock): screen the
  channel form with fixed {0, 4} only; run pairs and brute on it as
  well ONLY if its best fixed-filter L6 screen comes within 20% of the
  palette form's best L6 screen (i.e. the channel form might plausibly
  win — the gradient/scatter trap). Grey images and images without a
  palette always get the full channel-form search. This keeps the
  insurance from §3.2 without paying brute cost on flat images.
- **Minsum is NOT used**: per-row minimum absolute signed-byte sum
  sounds sensible but measured much worse than fixed filters on these
  images (i002 minsum 69,469 B vs fixed-0 55,063 B at L6) — it rewards
  filters that produce many small negative bytes regardless of
  match structure. Dropped.
- **No second brute pass**: re-running brute with pass-1 context
  (coordinate descent) measured exactly zero improvement on i003/i006.
  Dropped.
- Screening: every (form, filter-assignment) candidate is compressed
  once at zlib level 6, memLevel 8, default strategy, and ranked by
  (compressed bytes + PLTE/tRNS chunk overhead + 57 bytes PNG
  framing). Level 6 is ~5x faster than level 9 (15–100 ms vs
  140–470 ms per 3.7 MB stream here) and ranks candidates almost the
  same as level 9. Keep the best 2 filtered streams as finalists.

Validation of the screening model: my level-6 reproduction of the
scale's non-brute screen matched `scale_bytes` EXACTLY on five practice
instances (i001 13,547; i002 55,063; i005 18,669; i007 64,285;
i008 26,807) and came within brute-force distance on the other three —
so the pipeline's form/filter model is the same game the scale plays,
and the wins below come from searching harder and compressing harder.

### 3.4 Final zlib settings sweep (the finalists only)

Each finalist stream is re-compressed with several zlib settings and the
smallest output wins. Measured on the practice set (best form+filter
per image, bytes incl. overhead):

| setting | when it wins |
|---|---|
| level 9, memLevel 8, default | baseline best on flat/palette |
| level 9, memLevel 7, default | wins on 5/8 images (i002, i003, i005, i007, i008) by ~0.3–0.6% |
| level 9, memLevel 8, Z_FILTERED | wins big on some rich images (i006 pairs form: 178,606 vs 183,208, −2.5%); loses on flat/palette |
| level 8, memLevel 8, default | within ~0.5% of level 9, ~3x faster — screening aid only, never a finalist setting |

Rules from measurement: memLevel 8 beats memLevel 9 on screenshots
(confirms the account-1 lesson; m9 was worse-or-equal everywhere);
Z_RLE, Z_HUFFMAN_ONLY, Z_FIXED and windowBits < 15 are all much worse
and are never tried; level 9 vs 8 differs by <0.5% so level 8 is only a
screening shortcut. Finalist sweep: {L9/m8/def, L9/m7/def, L9/m8/fil}
— three full deflates per finalist, ~0.15–0.5 s each. Optionally add
L9/m7/fil as a fourth if the wall budget allows (phase 2 to measure).
No preset dictionary in the final stream — the checker's inflate has
no dictionary, so a preset dictionary would make the file unreadable.
One zlib stream, one IDAT chunk, Adler-32 as zlib emits it.

Combined best measured across all bench runs (per-image best of the
above): i001 12,496 (718 pts), i002 54,121 (678), i003 105,719 (680),
i004 105,554 (697), i005 16,528 (743), i006 178,606 (691), i007 60,724
(704), i008 24,835 (716) — mean 703.4. That is the core pipeline's
ceiling on practice: essentially account 1's level. The pipeline as
specified already includes everything that produced those numbers, so
phase 2 must additionally try the experimental levers in §3.5 and keep
only what beats the core on the practice set — otherwise the rebuild
risks landing within noise of 703.8.

### 3.5 Experimental levers (phase 2 must bench; ship only proven wins)

These are the only remaining stdlib-legal ways to close part of the gap
toward the ~760–790 reference, since Node's zlib level 9 is a greedy/
lazy matcher and a pure-JS optimal parser was already shown too slow
(account-1 lesson — do NOT re-attempt full optimal parsing, and do NOT
splice independently compressed raw-deflate blocks into one stream:
that was found invalid).

1. **Region-aware deflate block splitting via the streaming API
   (most promising).** Screenshots have strongly regional byte
   statistics (flat title bar vs text vs photo patch), so one dynamic
   Huffman table for a whole 3.7 MB stream is a compromise. Node's
   streaming `zlib.createDeflate` + `Z_SYNC_FLUSH` ends the current
   deflate block at a chosen point WITHOUT resetting the match window
   (only `Z_FULL_FLUSH` resets it) and WITHOUT breaking the single
   zlib stream — the output stays one valid zlib stream with one
   Adler-32, which the checker inflates normally. This is NOT block
   splicing: nothing is compressed separately and re-glued; it is one
   stream whose block boundaries are chosen by us. Experiment: flush
   at fixed row-group boundaries (e.g. every 90/180 rows) and/or at
   detected region changes (rows where the filter mix or byte stats
   shift), on the winning stream only; keep only if bytes shrink after
   paying ~5 bytes per flush plus a fresh Huffman table per block.
   Acceptance: must decode byte-exact through the kit checker AND beat
   the core pipeline's bytes on the practice set. If it never wins,
   drop it entirely.
2. **Brute force with a level-6 cost** instead of level 4: the cost
   function then matches the final compressor more closely, at ~2–3x
   the brute cost. Try on one rich + one alpha image; keep only with a
   measured win.
3. **Extra palette orderings**: first-appearance order and a greedy
   nearest-neighbour walk in RGB space. Measured differences vs
   count order are <=0.2% (often ties) — include only if free after
   the main budget is measured; never at the expense of a brute run.
4. **Extra filter assignment from pairs+brute agreement**: no — the
   two assignments are already both finalists via screening.

### 3.6 Fallbacks and safety

- Per-image try/catch: any failure (decode error, unexpected shape,
  exception in a candidate) falls back, for that image only, to the
  house-baseline shape — RGBA, every row Paeth, zlib level 9 — which
  is always valid and always beats 0 points. If even that fails, copy
  the input file verbatim (the starter's behaviour: valid, 0 points).
  One bad image must never kill the other seven.
- Top-level try/catch around the whole run: on catastrophic failure,
  write the fallback for every not-yet-written instance.
- Never delete `/output` itself; create `/output/<id>` with
  `mkdirSync(..., {recursive: true})` and write files inside it.
- Validate each output before writing is impossible cheaply — instead
  validate by construction (single writer module, CRC-32 table,
  exact chunk order IHDR [PLTE] [tRNS] IDAT IEND) and verify offline
  in phase 2 with the kit checker (§6).
- Output size cap 4 MiB is never approached (worst practice output
  ~190 KB), but assert it: if an output ever exceeded the cap, fall
  back to the baseline shape for that image.

## 4. Why this should beat the scale compressor and account 1

- **Scale is beaten by construction**: the scale screens a subset of
  this pipeline's candidates (palette count/luminance + channel forms;
  fixed filters + minsum + pairs; NO brute force; single zlib setting
  L6/m8/default) and takes the smallest. This pipeline screens a
  superset (adds brute force, fixed filters on the channel form even
  when a palette exists, more zlib settings at finalise) and finalises
  at level 9 — every scale candidate is (nearly) contained in the
  search, so the result is <= scale bytes up to screening noise. Scale
  = 666.67 pts; measured core = ~703 mean.
- **Account 1 is beaten by breadth, not by a new algorithm**: the
  measured wins over a plain "screen + L9/m8" build are (a) the
  memLevel-7 finalist (wins 5/8 images), (b) the Z_FILTERED finalist
  (wins up to 2.5% on rich images), (c) trying BOTH pairs and brute
  filter assignments instead of one, (d) screening the channel form
  even for palette-eligible images (i004-class cases). Each is worth
  a few points per image; together they are the margin over 703.8.
  The block-splitting experiment (§3.5.1) is the only shot at a larger
  step; without a proven win there, expect ~703–715 on practice.
- **Honest ceiling**: Node's built-in zlib is a lazy matcher; the
  reference's ~760–790 and oxipng's ~790–800 come from optimal-parsing
  deflate (zopfli-style), which cannot be reproduced in pure JS inside
  60 s and cannot be shipped (no native addons, repo <= 1 MiB, no
  network). This design does not pretend otherwise: it harvests every
  legal stdlib lever (forms, per-row filters, settings sweep, block
  boundaries) and measures everything. If phase-2 benching shows the
  core + experiments plateau at ~705, that is reported as the result,
  not dressed up.

## 5. Determinism guarantees

- No `Date`, no `performance.now`, no `Math.random`, no
  `process.env` reads for decisions (input/output dirs come from the
  documented `MAKEFUN_INPUT_DIR`/`MAKEFUN_OUTPUT_DIR` env vars with
  `/input`/`/output` defaults — same as the starter — but they only
  select paths, never search behaviour). No worker threads, no
  parallelism, no `Map`/`Set` iteration order dependence: palette
  ties are broken by explicit keys (count desc, then first-appearance
  index — record the index, do not rely on sort stability alone).
- Fixed candidate lists, fixed order, first-wins-on-tie everywhere.
  Node's `deflateSync`/`createDeflate` are deterministic for identical
  input + options + Node version. All arithmetic is integer
  (`Uint8Array`, `>>> 0` where needed); no floating point in any
  decision except the final points estimate, which is never used to
  choose output (choices are by integer byte counts only).
- Same input set + same code => byte-identical outputs across the two
  graded runs. Verified in phase 2 by running twice and comparing
  sha256 of all 8 outputs.

## 6. File layout

Single-file program (stdlib only), to keep the repo tiny (tie-break
favours smaller repos) and reviewable:

- `main.ts` — everything: PNG decode (chunk parse, inflate, unfilter),
  analyse, forms, filters (fixed / pairs / brute), screening (L6),
  finalise (L9 sweep + optional block-split experiment), PNG writer
  (CRC-32, chunk assembly), per-image + top-level fallbacks, driver
  loop over sorted `/input` ids. Plain JavaScript in a `.ts` file
  (erasable syntax only — no enums, namespaces, or parameter
  properties; Node 22 strips types natively). Only imports:
  `node:fs`, `node:path`, `node:zlib`. No other files are needed at
  run time. (Local Node here is v24.22.1; the grader runs Node
  22.23.4 — use only APIs present in Node 22: `deflateSync`,
  `inflateSync`, `createDeflate`, `constants.Z_*` are all stable.)
- `LICENSE` (MIT, copied from the kit starter's licence at submit
  time) + `.makefun/owner.json` (account 2's wallet; submit step, not
  part of this design). No README, no extra assets: every extra byte
  counts against the size tie-break.
- Expected repo size: ~20–30 KB total — far under the 1 MiB cap.

## 7. Fixed work budget (no clock anywhere)

Measured costs on this dev machine (shared ~1.5 CPU; grader is 1 CPU,
so assume ~1.5x slower there — local target is what keeps the graded
run safe):

| operation | cost here |
|---|---|
| decode + analyse one image | ~50–100 ms |
| one fixed-filter pass (3.7 MB) | ~5–40 ms |
| pairs assignment | ~270–320 ms |
| brute assignment | ~540–1,500 ms |
| one L6 screen (3.7 MB) | ~15–100 ms |
| one L9 final (3.7 MB) | ~140–470 ms |

Per-image fixed caps: at most 3 forms; at most 10 filterings and
therefore at most 10 L6 screens per image (worst case is a grey image:
palette-count {0, brute} + palette-luminance {0, brute} + channel
{0, 1, 2, 4, pairs, brute}; a non-grey palette image needs only 4–6
screens unless the 20% rule of §3.3 triggers the channel-form search);
brute at most twice per image (channel form + grey palette form);
finalists at most 2 streams x 3 zlib settings = 6 L9 runs (plus at
most 2 block-split variants if §3.5.1 is enabled). Images are
processed strictly in sorted id order, one at a time, and per-image
buffers are released before the next image starts, so peak memory
stays near one image's working set (~25 MB) rather than eight.
Worst-case rich/alpha image ≈ 4 s here; flat/palette image ≈ 1 s;
grey ≈ 2–3 s. Whole set ≈ 20–25 s here, ≈ 30–38 s on the grader's
1 CPU — inside 60 s with margin, and identical every run because the
counts are fixed. Phase 2 MUST measure the real total with `time` on
the practice set and trim candidates (in this order: drop the 4th zlib
setting, drop brute on the grey palette form, drop pairs on the
channel form when a palette exists) until the local total is <= 30 s.
If the total ever threatened the wall, the design prefers finishing
all 8 images with fewer candidates over perfecting a subset: an
unfinished set scores zero, a thinner search scores ~690+.

## 8. Verification plan (phase 2)

1. **Local grade**: `node cli/makefun.mjs grade-local --kit <kit> --bot
   <repo> --driver process` (docker if available) on the practice set.
   Require `passed: 1`, `answered: 8`, and record score + per-instance
   points. Target: beat account 1's 703.8 mean; stretch: 710–725.
2. **Checker-level format audit**: run the kit scorer
   (`program/scorer/score.ts` + `checker/check.mjs`) directly on the
   outputs; independently assert per file: signature, only allowed
   chunk types in order, bit depth 8, non-interlaced, colour type in
   {0,2,3,4,6}, CRCs valid, single zlib stream, 1280x720, size
   <= 4 MiB, and byte-exact pixels vs the input (decode both with the
   kit's own decoder and compare RGBA).
3. **Generality (anti-overfit)**: draw 2–3 extra sets with the kit
   generator from other drand rounds and bench the same binary on
   them; the per-theme means must hold up (flat >> rich/alpha), not
   just the practice 8. If a theme collapses on fresh draws, the
   pipeline is overfit and must be re-balanced.
4. **Fuzz round-trip**: synthetic RGBA buffers through encode->kit
   decode->compare, covering: all-transparent image, single colour,
   exactly 256 and 257 colours, grey+partial-alpha, single
   transparent colour with all others opaque, random noise, vertical
   gradient with 256 colours (the palette-vs-channel trap), 1-pixel
   rows of each filter. Every case must decode byte-exact.
5. **Determinism**: run the program twice on the practice set;
   `sha256sum` of all 8 outputs must be identical. Also run twice
   under `taskset -c 0` (single CPU) to approximate the grader.
6. **Wall time**: `time` the full practice run locally; require
   <= 30 s here (=> ~45 s worst case on 1 CPU). Never tune by clock.
7. **Repo size**: `du -sb` the submitted repo; require << 1 MiB.
8. **Regression vs scale/baseline**: every instance's bytes must be
   <= its `scale_bytes` (else that instance scores below 666.67 and
   something is wrong) and the mean must beat the fixed-paeth
   baseline's score on the same set (compute the baseline by running
   the kit's `baselines/fixed-paeth/main.ts`).

## 9. Open questions for phase 2 (to be answered by benching, not guessing)

- Does block splitting (§3.5.1) win anywhere? If yes, what split rule
  (fixed row groups vs detected region changes) and how many blocks?
- Does brute-with-level-6-cost (§3.5.2) beat brute-with-level-4-cost
  enough to pay ~2–3x brute time?
- Is the L6 screen's ranking of (stream, strategy, memLevel) triples
  reliable enough to pick L9 finalists, or must the finalists be
  chosen at L9?
- On fresh generator draws, do alpha images ever present a usable
  transparent key, and do grey images ever carry partial alpha
  (type 4 path)? The code must handle both; benching says how much
  they matter.
