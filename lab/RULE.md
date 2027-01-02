# Terminal session in the start-order list: what it does to the other helpers. Written before any run

One commit (cbb5aa4d411b and this branch's parent recorder). The release's own action records the list on ubuntu-latest x64;
every platform builds with that list, put in place of the committed file (the new minimum refuses the old list when named). `before`: the recorder of the parent commit. `after`: the new one.
`copy1`, `copy2`: byte copies of `before`. Helpers: usage, history scanner, chat reader host and worktree host together, no daemon.
Same work and files (seed 99) as in the earlier order tests. 5 rounds, order rotated, page cache dropped (not on Windows). Medians.

Linux x64 and arm64: `after` may not be above `before` by more than
- program pages (PSS): 0.2 MB, 6 s after start and 8 s after work;
- total memory (PSS): 0.2 MB after start, 1.4 MB after work;
- warm start, each helper alone, 60 rounds: 5 %.
Windows x64 (working set, private working set) and macOS arm64 (footprint, resident): summed over the helpers, limit = spread of
the three equal builds, at least 0.2 MB; a spread above 1 MB after start or 3 MB after work is unanswered.
Warm start there: limit = spread, at least 2 %; a spread above 5 % is unanswered. 200 rounds on Windows, 600 on macOS.

One number over a limit, unanswered, or a failed or missing round means that platform is not passed.

Recording: two release recordings on the same runner must each have 5,500 functions or more, differ in at most 1 % of them, and
take at most 150 s each (the step's limit is 240 s).
