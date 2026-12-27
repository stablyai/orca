# Does setting the two line fields at creation (#87558) cost anything, and does it make typing faster?

`base` = main `d8f38ced90f`, `fix` = `2a3ab06584a` (one file, two fields), `same` = a second copy of `base` (control). Written before any measured job. Until now only the difference between identical builds has been looked at; no number of `fix` from CI builds of this commit has been printed. A few quick local tries of `fix` on a busy machine and the earlier study (about 3% less daemon processor time on x64) are known.

Two separate questions:

1. **Not slower and no more memory anywhere.** Required to merge.
2. **Typing beside a flood gets faster on x64.** Said only if shown; not needed to merge.

## Part A: the whole server on Linux

8 jobs on x64 and 8 on arm64, 18 rounds each. In every round six servers run side by side on 3 cores: Node and Bun, each as `base`, `same` and `fix`, all with the same terminal host program; random folders and random order. Rows: `typingFlood` (80 keys beside a flood, median), `output50` (50 MB of output), `memory` (server plus daemon with 32 terminals, 30 of them with full scrollback). Number: difference from `base` in the same round, median per job. Then over the jobs: mean and its one-sided 95% upper bound (Student's t).

A row passes when that upper bound is under the limit: typing +1 ms, output +2%, memory +3%. It is **no answer** when the control's own bound is over the limit on either side. The whole part is no answer when a job, round or number is missing, or a server runs another program than named. Question 1 needs every row to pass, on Node and Bun, x64 and arm64. Processor time of the daemon is reported, not judged.

Question 2: typing on x64, Node and Bun averaged per job. **Shown** when the two-sided 95% interval lies wholly below 0 and the control's does not.

How often identical builds would miss by chance (`judge.py --simulate`, spread between jobs taken from earlier runs of nearly identical builds, scaled to 18 rounds): each typing and output row at most about 0.1%, memory about 0.1% (its spread is an estimate from one round). All 12 rows together: about 1%. A true gain of 0.6 ms would be shown in about 90% of runs, 0.9 ms almost always; no gain would be called a gain in at most 2.5%.

## Part B: lines on every platform

Written and committed separately, before its first measured job.

## Both

One attempt. No limit, round count or row changes after the first measured job. A job lost to the runner itself (no result file) may be repeated once; a job that ran is never repeated.
