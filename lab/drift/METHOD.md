# Why main starts slower and holds more memory than v1.4.324

Diagnostic, no verdict on any PR. Written before any number of these runs.

**Seen before** (run 52314815950, main `40ddfe8bfc2` against v1.4.324, server on Node): `orca serve` starts 3.4 to 4.6% slower, SSH servers 1.2 to 1.8%, and the quiet server holds 2 to 3 MB more.

**Stage 1, servers side by side on one machine, each from its own files, all started by the same launch code:**

| Arm      | Code                                                       |
| -------- | ---------------------------------------------------------- |
| `relpub` | v1.4.324 as published                                      |
| `rel`    | v1.4.324, built here like the others                       |
| `same`   | a copy of `rel`: the control                               |
| `p281`   | 281 commits after the branch point of v1.4.324             |
| `p716f`  | 716 commits after it (with a change that only affects Bun) |
| `p1147f` | 1147 commits after it (same)                               |
| `main`   | `ca105d5891d`, 1617 commits after it                       |
| `m1745`  | `40ddfe8bfc2`, the main that showed the drift              |
| `pre`    | the commit before #89494                                   |
| `z`      | #89494                                                     |
| `now`    | main at the start of this search, `d2852931d78`            |

**Run:** `orca serve` and SSH, x64 and arm64, 4 jobs each; 40 rounds of starts (first and later start in turn) and 4 rounds that also wait 5 quiet minutes. Random order every round.

**Rows:** time to ready, processor time of the start, private dirty memory of the server 8 s after a first and a later start and after 5 quiet minutes; size of the program files and of the compile cache as evidence for "more code".

**Reading it:** per job the median over rounds of the paired difference against `rel`; mean and 95% interval over the 4 jobs, and the same over all rounds pooled.

1. The drift is still there if `now` against `rel` is slower with an interval above 0 in at least three of four groups for that kind of start. Same for memory.
2. If it is, a step between neighbours of 0.7% or more (memory: 0.5 MB or more) that points the same way in all four groups is a suspect. It is split with new runs until single commits are left; a commit counts as a cause only after a second run shows it again.
3. "More code from new features" is only said if the growth is spread over the steps and follows the size of the program files, without one step that stands out.
