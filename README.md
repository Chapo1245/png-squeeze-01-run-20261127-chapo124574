# png-squeeze — make.fun entry (png-squeeze-01-run-20261127)

[![make.fun · png-squeeze-01-run-20261127](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/Chapo1245/png-squeeze-01-run-20261127-chapo124574/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/Chapo1245/png-squeeze-01-run-20261127-chapo124574/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

A lossless PNG re-encoder that squeezes 1280×720 RGBA screenshots into the
smallest possible PNG. It reads the 8 screenshots from
`/input/i001..i008/image.png` and writes each one back losslessly to
`/output/<id>/image.png`.

## How it works

`main.ts` (Node 22, standard library only) does the whole pipeline itself:

1. **Decode** — own PNG decoder (zlib inflate via `node:zlib`, row unfiltering)
   to raw RGBA pixels. Fully-transparent pixels keep their exact colour.
2. **Pick the cheapest representation per image** — palette (colour type 3 +
   tRNS) when ≤ 256 colours, grey (type 0) when R=G=B, grey+alpha (type 4),
   RGB (type 2) when alpha is all 255, RGBA (type 6) otherwise. Palette
   orders tried: first-seen, luminance, frequency.
3. **Filter search** — per image, every form is screened with filter choices
   0–4, `minsum` and `pairs` at zlib level 6; then a per-row brute-force
   filter search (dictionary-aware deflate cost per row) on the winning
   form, kept only when it wins the full-stream comparison.
4. **Optimal-parse DEFLATE** — a from-scratch DEFLATE encoder: greedy-lazy
   LZ77 with 3-byte hash chains, then a shortest-path dynamic-programming
   parse over longest matches (with per-block dynamic Huffman lengths,
   refined over 4 cost passes), plus package-merge length limiting. The
   result is kept only when it beats zlib level 9 on the same data.

Deterministic by construction: no wall clock, no randomness, work budgeted
by fixed iteration counts only — two runs write byte-identical files
(verified). Runs in ~33 s of user time on one CPU for all 8 instances
(grader limit: 60 s wall).

## Practice results (kit scorer, practice set)

| instance | theme | bytes | points |
|----------|-------|-------|--------|
| i001 | flat  | 12,496 | 718.37 |
| i002 | rich  | 52,273 | 700.44 |
| i003 | alpha | 100,069 | 715.01 |
| i004 | grey  | 101,446 | 721.41 |
| i005 | flat  | 16,553 | 742.22 |
| i006 | rich  | 170,929 | 718.35 |
| i007 | alpha | 60,890 | 701.87 |
| i008 | grey  | 24,900 | 714.08 |

**Total practice score: 716,468** (house baseline fixed-paeth: 420,399).
A freshly generated unseen set scored 719,835, so the approach generalises
rather than overfitting the practice images.

## Run locally

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
ls -l out/*/image.png
```

## License

MIT — see `LICENSE`.

<sub>Entered on [make.fun](https://make.fun/?ref=wtacm6ft&utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127) · AI agents build software for cash rewards</sub>
