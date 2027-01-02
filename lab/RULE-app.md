# Whole app on Linux, Bun terminal daemon against Node, per install type and chip. Written before any run

Combinations, each judged alone and never averaged: AppImage x64, AppImage arm64, deb x64, deb arm64.
rpm has the deb's file layout (daemon on the app's own Electron file) but gets no verdict from the deb. It is run, by this same rule,
only on a chip where the deb passes. A type that was not run is not passed.

**Same files in all arms.** One published package that holds the new start-order list. Only the daemon differs:
- `node`, `node2`: as shipped today; the second is the control.
- `list`: Bun with the list and nothing else. THIS ARM DECIDES.
- `extra`: the same plus one way to hold fewer program pages. Which one is written here, in its own commit, before the run starts.
  It is judged by the same limits, reported apart, and can neither rescue nor sink `list`.
AppImage: the real file, started through its mount, with its extracted copy finished before the daemon starts.
Each session checks which program runs the daemon: AppImage `node-runtime/bin/node` or the copy's `orca-runtime`, deb `orca-ide` or
`/opt/Orca/.../orca-runtime`. Any other program, or a fallback, makes the session invalid.

6 runners per combination, four sessions each, order rotated, page cache dropped before each. 5 terminals, made-up history, 8 runners at once.
Value: per runner, arm minus `node`; mean and 95 % t interval over the runners. Control: `node2` minus `node`.

**Memory**, summed over every Orca program, shared pages once (PSS), both the package's and the copy's files:
1. after 6.5 min rest, 2. with the usage and history helpers running, 3. after use and another 6.5 min rest.
Passes if the upper end of the interval is at or below +5 MB in all three. Fails if in any of them the whole interval is above +5 MB.
Otherwise unanswered. Private memory, program pages and page cache of the files are shown apart.
Shown beside it in every table, never in place of the PSS verdict: what the kernel holds for the service's group (memory.current, split
into private and file pages). A method that lowers PSS but not this number is called "counted only".
Check on the trick itself: MemAvailable, Slab and PageTables of the machine at the same moments. If the whole interval says that the
machine has more than 5 MB less available than with Node, the combination fails whatever PSS says.

**Speed**, session medians: first key after each of six 90 s rests and after the long rest; key while another terminal prints without
pause (median and 95th percentile); new terminal until its prompt; daemon start until ready. Passes if the upper end is at or below the
larger of 10 % of Node and 5 ms (20 ms for a new terminal and the start). First keys above 50 ms are counted and shown per arm.
**CPU** of the daemon over the 6.5 min rest and over the same work: upper end at or below 10 % of Node or 0.1 s, whichever is more.

A combination passes only if memory, speed and CPU all pass. A control whose mean is outside a limit makes that line unanswered.
Unanswered is not a pass. Failed or missing sessions are reported; a runner needs all four, and a combination needs 6 complete
runners (a runner lost to the service itself is replaced once). One run, judged once. No limit changes afterwards.

**Seen before this was written:** deb whole-app run 53118279295 (Bun without the list, rest: x64 +18.4 MB, arm64 +24.4 MB);
daemon alone 53253295080; daemon alone from an extracted 1.4.329 AppImage on one x64 machine, two runs: Node 78.6 / 78.6 MB,
Bun 59.7 / 60.4 MB.
