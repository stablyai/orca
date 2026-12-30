# Does arm64 need its own recording? Fixed before the run

One commit (259a859721a, whose committed list was recorded on x64 from the same code). Builds: `main` (main's old list), `x64` (the committed list), `own1` and `own2` (two recordings made on the measuring machine).
Method of RULE-2.md: same `cp`, cache refresh per block of 5 rounds, order rotated, whole blocks resampled. 2 arm64 machines and 1 x64: 15 work and 30 command rounds each.

arm64 gets its own recording only if, on arm64, `own1` and `own2` both beat `x64` with the whole 95% range by more than

- 2% total memory at boot, after the recorded commands or at the end, or
- 1% on later calls of the quick commands.

Otherwise one x64 recording serves both. Missing or failed samples: no answer.

Also reported, no rule: seconds for each recording and build; entries shared between recordings of the same commit, on one machine and across chips; a recording stopped by `timeout` leaves the committed list, no process and no folder.
