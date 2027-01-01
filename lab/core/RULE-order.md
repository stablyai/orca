# Probe: does a start-order list fix the Bun core's file pages?

Written before anything was recorded, built or measured. One run, judged once by `judge-order.py`. No claim against the core in main.

**Programs.** `bun`: today's `orca-runtime-core`, the same file as in run 53144023073. `list`: same commit and settings, built with a list recorded from one short session of the large profile (start, rest, work, rest), merged as the existing lists are. The recording needs one switch in the build script, in the test build only.

**Rig.** As in `RULE.md`: same app build, large profile, Node daemon, unpackaged, Linux x64. 4 runners, each `bun` and `list` once, in a fixed mixed order. Rest (6.5 min), work, rest after work (10 min).

**Bar.** Whole-app droppable file pages at rest after work, `bun` minus `list`, at least 120 MB on **all four** runners. Otherwise the core question is closed for memory. A lost session means not passed. Nothing is repeated.

**Described, not judged.** The same at rest, own memory, and how the core's file pages split: program code, read-only data, other mapped files. `bun-one` and `list-one` are the same programs with the kernel mapping one page per fault instead of 16 (`fault_around_bytes` 4096). The difference is what is mapped only because the kernel maps neighbours that are already in the page cache.

**Before the four runners** one short session each of `list` and `bun-one` checks the rig; its numbers are not used.
