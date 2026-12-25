# Pass rule for a JIT Bun server core against Node

Written before the first runner result. Terminal daemon on Node in every arm. Synthetic data only.

**Arms**, all up together in one job, one active at a time, order random within each round:
`nodeA`, `nodeB` (identical), `jit`, `fast` (jit + ASCII fast path), `fastmem` (fast + `--smol`, forced RAM size, shrink when quiet).

**Reference:** the mean of `nodeA` and `nodeB` in the same round. For the identical-arm check: `nodeB - nodeA`.

**Statistic:** p50 rows and output times: median over rounds of the paired difference. p95 rows: difference of the p95 of all samples pooled. 95% interval: bootstrap over whole rounds within each job (4,000 draws for medians, 600 for p95).

| Row                                  | Margin                          |
| ------------------------------------ | ------------------------------- |
| Typing during a flood, p50           | 5 ms                            |
| Typing during a flood, p95           | 10 ms, or 10% of Node if larger |
| Ctrl+C until the prompt is back, p50 | 5 ms                            |
| Ctrl+C until the prompt is back, p95 | 10 ms, or 10% of Node if larger |
| 10 MB plain output                   | 5%                              |
| 5 MB colour output                   | 5%                              |

1. **The runners must be able to tell.** For each row the `nodeB - nodeA` interval includes 0 and reaches no further than the margin either way. If not, add rounds once (double). Still not: the row is "not resolved", which means not proven, which means we do not ship.
2. **An arm passes** only if on every row the upper end of its interval is within the margin, and it is not reliably slower by a small amount either: the lower end is at most 1 ms (1% for output).
3. **No failed operation** in the arm that Node does not also have.
4. **No picking winners.** The first run only chooses one arm. That arm must pass again in a second, separate run with `nodeA` and `nodeB`; the second run decides.

Reported without a gate: quiet typing, CPU. Any row where Bun is slower is listed first.

## After run 1, before run 2

- Run 1 (185 rounds) resolved typing and output. `fastmem` failed every gated row; `jit` and `fast` were within every margin. Ctrl+C was **not resolved**: `nodeB` was reliably 1.5 ms slower than `nodeA` over only 54 complete rounds.
- Cause: the flood was `while :; do seq 1 20000; done`. Bash keeps looping when the interrupt lands between two `seq` runs, so the prompt never came back. All arms lost presses this way, and plain bash without Orca does too. The flood is now one long `seq`.
- Chosen arm: `jit`, because it needs no extra code. Margins and statistics are unchanged. Run 2 uses only `nodeA`, `nodeB`, `jit` from the same binaries, which also gives the one allowed doubling of rounds. Run 2 alone decides.

## Run 3 (2026-12-25), written before its first result

Main now has a typed xterm and a single loop for plain output, so the no-JIT server gets another chance. Arms: `nodeA`, `nodeB`, `jit`, `aot` (`--aot`), `aotsmol` (`aot` with `BUN_OPTIONS=--smol`). Margins, statistics and conditions 1-4 are unchanged. This is a screening run: it may only choose one arm, which must pass again in a separate run.

## After run 3, before run 4

- Run 3 (377 rounds): every row resolved, no failed operation, `jit`, `aot` and `aotsmol` all pass. Slower than Node but inside the margin: typing in a flood, `aot` +0.5 ms p50 and +0.9 ms p95; Ctrl+C p95 +1.4 ms.
- Private memory of the server: Node 264-273 MB, `jit` 166, `aot` 51, `aotsmol` 52.
- Chosen arm: `aot`. It uses the least memory, and `--smol` adds a setting without saving more. Run 4 uses only `nodeA`, `nodeB`, `aot`, rebuilt from the same source. Margins and statistics are unchanged. Run 4 alone decides.

## After run 4, before the arm64 run

- Run 4 (596 rounds, x64): `aot` passed on every row, 51 MB against 278 / 281 MB.
- arm64: same arms, margins and statistics on GitHub's arm64 machines. `aot` is the only candidate, so this one run decides for arm64.

## After the first arm64 run, before the second

- Run 1 on arm64 (638 rounds): `aot` FAILED. Typing in a flood +1.85 ms, Ctrl+C +1.58 ms.
- Cause: one prompt-keyword regex that runs on every chunk. AOT on arm64 needs 710 us per 64 KB of digits, Node 7 us, AOT on x64 3 us. In a profile it is 13% of the server's time.
- Change: Bun searches for the same words without a regex. Node's code is untouched.
- Run 2 on arm64: arms `nodeA`, `nodeB`, `aot`, same margins and statistics. It alone decides for arm64.

## After the second arm64 run, before its doubling

- 670 rounds: `aot` is faster than Node on every gated row, but 10 MB plain output is **not resolved**. `nodeB` was 14.6 ms (1.6%) faster than the identical `nodeA`, interval -20.0 to -9.0. Under condition 1 this is not a pass.
- The gap differs per machine (+10 to -52 ms), so it looks like chance differences between server processes.
- Doubling, allowed once: six more machines (jobs 7-12), the same binaries, the same 75 minutes. All 12 jobs are pooled in one `gate.py` call with nothing changed or left out. That pooled result decides. If any row is still not resolved, arm64 is "not proven" and does not ship from this data.
