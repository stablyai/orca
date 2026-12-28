# Does #89382 (64-byte lines, static options, lazy lists, switch dispatch) cost speed or memory?

`base` = main `936d16c9b17`, `fix` = `e7716683701` (the PR, its review's fixes and that main), `same` = a second copy of `base` (control). Only `src/packages/xterm` differs. Written after a trial that compared identical copies of an older main (runs 52386249277, 52386249491, 52386249501) and before any counted run. No number of the PR from CI has been printed. Known before: the PR's own numbers, short tries on a busy machine, and there about +1.7% memory for accented rows on Bun with an earlier head.

## A. The terminal alone (`bench`)

Linux x64, Linux arm64, Windows x64, Apple silicon: 8 jobs each. Programs: compiled Bun, Node as shipped (`node`), Node with the fast path (`nodeFast`), the desktop's terminal in a hidden Electron window (`page`). Rounds: `rounds.json`. A round starts one process per build; they take turns, 6 warm-up turns and 12 counted. Rows: reading six kinds of output, snapshot, restore, reading the text back, resize, opening terminals. Memory after garbage collection, empty and full, with fully linked and fully accented rows, once per job; resident memory is reported.

Number of a job: trimmed mean over its rounds of the difference from `base` in %. Processor time; elapsed time on Windows. Limit 2% for time, 1% for memory.

## B. The packed servers (`server`), Linux x64 and arm64, 8 jobs each, 20 rounds

Node and Bun, each copy with its own files: 50 MB of output, coloured output, typing beside a flood, memory with 32 terminals empty and after full output (the server keeps 1000 rows per terminal). Limits: output 2%, typing 1 ms, memory 3%. Median over the rounds, one number per job.

## C. The desktop window (`window`), Linux, 4 x64 + 4 arm64 jobs

A build of each side laid over one packaged app; GPU drawing on (software GL) and off, and normal use with it on. Memory of the window: highest while output runs, 10 s and 390 s after, in normal use: median of the pairs at most +10 MB, +25 MB for the first two without GPU drawing, where the trial's identical builds were up to 43 MB apart. After a forced clean-up +5 MB. The process that holds the terminals +5 MB. Time of a million lines +5%. Processor time is reported.

## Verdict of a row

- NO ANSWER: the control's one-sided 95% bound reaches the limit on either side.
- WORSE: mean at least +0.7% (0.3 ms typing, 2 MB or 2% in C) and the two-sided 95% interval wholly above 0, even if under the limit.
- NOT SHOWN: the one-sided 95% upper bound reaches the limit.
- otherwise passed; `better` is the mirror of WORSE.

## Second stage

There are about 300 rows, so a few identical ones would be called WORSE or NOT SHOWN by chance. Every row of A that does not pass, and the whole of B or C for a platform where a row does not pass, is measured once more on 8 new runners with at least the same rounds (A: only those rows, up to 60 rounds). The second stage alone decides: WORSE there needs a 99% interval above 0. WORSE = a regression. Rows still NO ANSWER or NOT SHOWN are listed as unanswered, never as passed. No third stage.

Rows that jump between two speeds from one start to the next (seen for wide characters on Node in identical builds) also get the share of slow starts reported.

## Parts (`parts`), Linux x64 and arm64, 6 jobs each, 12 rounds

Main plus one part each: lines, options, lazy lists, parser. Reported to say which part gains or costs; it doesn't decide the verdict. Parts of a row that is WORSE on another platform are measured in its second stage.

No limit, round count or row changes after the first counted job. A job without a result file may be repeated once; a job that ran is never repeated.
