# Total memory after work on Linux: second and last test. Written after run 53255981245, before this one

There every number passed on Windows and macOS, and on Linux all but one: total memory (PSS) 8 s after work, limit 1.4 MB, was
+3.66 MB on x64 and +5.84 MB on arm64. So the list is NOT passed. The byte-identical copies differed from each other by 2.2 and
6.6 MB on the same number: each helper's heap ends either low or high, and a median of 5 falls on either side. But on x64 the
usage service was high in 3 of 5 rounds with the new list and in 0 of 15 without it, so this may be real.

Same commit, same two lists (artifact of that run, compared by checksum), same helpers, work and files. Only Linux, only this number.
Builds `before`, `copy1` (byte copy of it) and `after`. Four runners per chip, 30 rounds each, order rotated, page cache dropped.
Number per round: `after` minus the mean of `before` and `copy1`. Mean over 120 rounds, because a two-level number has no steady median.

Limit unchanged: 1.4 MB. Passed only if the upper end of the 95 % interval of that mean (10,000 resamples of rounds, seed 1) is at
or below 1.4 MB, on both chips. Otherwise the list is not proposed as it is. `copy1` minus `before` is shown beside it.
A missing or failed round means not passed. The numbers of the first run are not mixed in. No third test.
