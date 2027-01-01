# Desktop core: in the main process, in an Electron helper, or on Bun

Written before the counted run. Judged once by `judge.py`; no extra runs, no replaced runners, no changed limits.

**Sides.** `main` and `main2` (the same thing twice, the control), `elec` (core in an Electron utility process), `bun` (core in the Bun program `orca-runtime-core`). Same commit (704002d2, the code of 1.4.330-hourly.202701011101), one build, unpackaged, Linux x64, GitHub's `ubuntu-24.04` runners. The terminal daemon runs on Electron's Node on every side.

**Runs.** 12 runners per profile, at most 8 at a time. Each runs all four sides once, in an order drawn beforehand (`run.json`). Every session starts from a fresh copy of the same made-up profile.

**Profiles.** `new`: 1 project at start, 5 more added when the work begins. `large`: 20 projects, 300 chats.

**States.**
1. Rest: 6.5 min after the window is usable.
2. Work: 10 terminals printing 100 lines/s each, 5 stand-in agent chats, file edits every 3 s, 12 rounds of switching project and typing. Memory is the mean of 4 readings while all of it still runs.
3. Rest after work: 10 min after the work ends.

**Memory.** Every Orca process, shared pages counted once (PSS), plus swap. Split into own memory and file pages the system can drop.

**Verdict, per profile.** Per runner: `bun` minus the mean of `main` and `main2`. "Worth it" needs the whole 95 % interval to be within the limit in all three states: at most +5 MB at rest, at least 40 MB lower under work, at least 40 MB lower after work. Anything else is "not worth it for memory". Overall "worth it" needs both profiles.

**Unanswered (= not passed).** Fewer than 10 runners with all four sessions complete, or `main2` minus `main` more than 10 MB on average in any state with an interval that excludes zero. A session that fails is reported with its reason and not repeated.

**Reported, not judged.** Longest main-thread block, round trips to the core, time from key to screen, CPU seconds under work, time to a usable window.

**Known differences from a real install.**
- One line is changed in this build, for every side: it lets the rig choose the daemon's program. Without it a core on Bun always puts the daemon on Bun too.
- Helpers run the shipped program on `main`, `main2` and `elec`, and the core program on `bun`, so a Bun core shares its pages with its helpers.
- The core program was built without a start-order list for the core, which can raise its file pages.
- The window is really shown, on the runner's virtual display.

**Seen before this rule was written.** One short trial session per side and profile (run 53139988972, 1 min rest, 1.5 min rest after work). `bun` was above `main` in every state: +64 and +82 MB at rest, +92 and +103 under work, +83 and +64 after work (large, new). Those sessions are not counted.
