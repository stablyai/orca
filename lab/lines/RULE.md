# Does setting the two line fields at creation (#87558) cost anything, and does it make typing faster?

`base` = main `d8f38ced90f`, `fix` = `2a3ab06584a` (one file, two fields), `same` = a second copy of `base` (control). Written before any measured job. Until now only the difference between identical builds has been looked at; no time or memory number of `fix` from CI builds of this commit has been printed. A few quick local tries of `fix` on a busy machine and the earlier study (about 3% less daemon processor time on x64) are known.

Two separate questions:

1. **Not slower and no more memory anywhere.** Required to merge.
2. **Typing beside a flood gets faster on x64.** Said only if shown; not needed to merge.

## Part A: the whole server on Linux

8 jobs on x64 and 8 on arm64, 18 rounds each. In every round six servers run side by side on 3 cores: Node and Bun, each as `base`, `same` and `fix`, all with the same terminal host program; random folders and random order. Rows: `typingFlood` (80 keys beside a flood, median), `output50` (50 MB of output), `memory` (server plus daemon with 32 terminals, 30 of them with full scrollback). Number: difference from `base` in the same round, median per job. Then over the jobs: mean and its one-sided 95% upper bound (Student's t).

A row passes when that upper bound is under the limit: typing +1 ms, output +2%, memory +3%. It is **no answer** when the control's own bound is over the limit on either side. The whole part is no answer when a job, round or number is missing, or a server runs another program than named. Question 1 needs every row to pass, on Node and Bun, x64 and arm64. Processor time of the daemon is reported, not judged.

Question 2: typing on x64, Node and Bun averaged per job. **Shown** when the two-sided 95% interval lies wholly below 0 and the control's does not.

How often identical builds would miss by chance (`judge.py --simulate`, spread between jobs taken from earlier runs of nearly identical builds, scaled to 18 rounds): each typing and output row at most about 0.1%, memory about 0.1% (its spread is an estimate from one round). All 12 rows together: about 1%. A true gain of 0.6 ms would be shown in about 90% of runs, 0.9 ms almost always; no gain would be called a gain in at most 2.5%.

## Part B: lines on every platform

Written after a noise check of identical builds (`base` against `same`) and before the first measured job. The daemon's own `Session` with its terminal emulator, and the desktop's terminal in an Electron window that is never shown, are fed the same output without a server.

Platforms: Linux x64 and arm64, macOS on Apple silicon and Intel (4 jobs each), Windows x64 (8 jobs, it is the noisiest). Programs: `node` (as shipped, xterm's fast path off), `nodeFast` (fast path on), `bun` (compiled ahead of time, as shipped), `page` (hidden Electron).

Time: the three builds stay open side by side and take turns, 2 MB at a time in a new random order; 10 turns to warm up, then 20. A round's number is the mean difference from `base` over these 20 without the outer fifths; a job's number is the same kind of mean over its rounds (`rounds.json`). Processor time everywhere except Windows, where that clock is too coarse and elapsed time is used. Memory: heap plus external memory after garbage collection for 200 terminals (100 in Electron, a quarter of that for `marks`) with full scrollback: `seq` plain, `logs` coloured, `marks` accents and links; once per job. Resident memory is reported, not judged.

Same test as part A: the one-sided 95% upper bound over the jobs must be under +2% for time and +1% for memory, and the control's bounds inside the same limits on both sides, otherwise that row is no answer. A platform with a missing job or number is no answer. Question 1 needs every row of every platform.

By `size.py`, drawn from the noise check, identical builds miss at least one of the 20 time rows in about 1% of runs. The memory rows of identical builds were equal to within 0.04% wherever the program had enough memory. Parts A and B together: about 2%.

## Both

One attempt. No limit, round count or row changes after the first measured job. A job lost to the runner itself (no result file) may be repeated once; a job that ran is never repeated.

## Note after a failed job, before anything was judged

Part B, Linux x64 job 3 ended without numbers: a bench program did not connect within 120 seconds of starting. The log does not say which one, so calling it "lost to the runner itself" is a borderline reading. Decided with the coordinator: the job is repeated once, on the same commit and rule, and this is disclosed. If the repeat fails too, Linux x64 in part B is **no answer**. Separately, `starts.py` starts every bench program 4000 times or more per build; a hang seen only with `fix` blocks the merge until it is explained.

## Part C: memory of the whole server, measured again

Part A stands as **not passed**. Its memory row was set up wrongly: `base` and `same` ran from the same files, so Linux split the memory of those files between them, and `fix` was charged for all of its own. Three servers of the same unchanged build showed it: 248 MB each for two that share files, 396 MB for one with its own copy. The coordinator approved exactly one new measurement of memory. Written before it, and after a pilot of unchanged main against itself in three separate copies (4 machines, 12 rounds, no build of `fix` present): totals of identical builds were within 0.6% of each other by the median of a machine's rounds in most pairs and within 1% in all.

8 jobs on x64 and 8 on arm64, 30 rounds each. In every round six servers run side by side, Node and Bun as `base`, `same` and `fix`, **each slot copied to its own files**, with 32 terminals, 30 of them with full scrollback. Read 12 seconds after the last one is filled; the readings at 4 and 20 seconds are kept but not judged. Number: difference from `base` in the same round, median per job, in % of `base`; then the mean over the jobs with Student's t.

- **Total** (daemon plus server, shared pages split): passes when the one-sided 95% upper bound is under +3%.
- **Private memory** (private dirty, daemon and server each on its own): misses when that bound is not under +3%, and also on a **clear rise**: mean at least +0.7% with the two-sided 95% interval wholly above 0.
- No answer when the control's bounds leave 3% on either side, or a job, round or number is missing, or a server runs another program than named.
- Private clean, anonymous and shared pages are reported per process, not judged.

Every row must pass on both processors and both runtimes. By `memory-judge.py --size`, drawn from the pilot, identical builds miss at least one of the 12 rows in at most about 5% of runs. A real rise of 1% in private memory (about 0.7 MB in the daemon) is caught in 57 to 97% of runs depending on the row, 2% nearly always. One run, no further tries.
