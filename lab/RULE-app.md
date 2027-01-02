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

# Changes before the first counted run, 2 January (nothing counted yet)

**Order: AppImage x64 and arm64 first**, each by itself. deb and rpm later, by the text above plus 1 to 6 below.

1. **Noise.** The no-change value of a runner is the mean of (`node2` - `node`) and (`bun2` - `bun`): two same-program differences, built like the
   real value. For memory its whole 95 % interval must lie inside -5..+5 MB, else that line is unanswered, whatever the real value says.
   Same for speed and CPU with their own limits. This replaces "a control whose mean is outside".
2. **Two memory answers, both reported.** "Not worse": upper end at or below +5 MB (needed to pass). "Saves memory": whole interval below 0.
   An AppImage combination passes only if it is not worse in all three moments AND saves memory in all three.
3. **Arms for AppImage:** `node node2 bun bun2`, all from one published hourly that holds the order list; `bun` is the `list` arm above, and there is no
   `extra`. A runner's value is mean(`bun`, `bun2`) - mean(`node`, `node2`). 10 runners per chip, 8 at once; 9 complete ones are needed.
   Order rotated over the runners. The daemon must be the copy's `orca-runtime` or the copy's Node, else the session is invalid.
   The hourly may know the switch under its old name; the started program and its start are the same.
4. **Added to speed:** time to print 1,000,000 lines (median of 6): limit 10 %. Daemon start is the median of 6 starts, the key beside a flood has 120 keys.
   CPU limit as above, over the first rest and over those 6 prints, daemon and terminal helper together.
5. The first key after 6.5 min is pressed after both long rests, mean of the two; the screen draws every 17 ms, so one key alone says little. The limit stays.
6. A key that is not drawn in 20 s counts as 20 s and is listed.

**Part 2, what people do with an AppImage** (`user.mjs`; x64 and arm64, Node and Bun, the same steps; released 1.4.329 as the older version):

| Step                                                                                                                                  | Passes when Bun does what Node does, and                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Update while terminals run, app closed, new file over the old                                                                         | the shells keep their pids, the counter never stops, text and a shell variable are still there, a new terminal works |
| The same again after closing once more; then back to the old version                                                                  | the same                                                                                                             |
| The daemon's copy deleted while it runs                                                                                               | the same, before and after a 65 s rest, and after the app is closed and opened                                       |
| Copy missing, cannot be made, without Node, or with a missing, cut, unreadable or zero-filled runtime, or without the terminal helper | a terminal opens, on Node, and the next start is on Node where Bun failed; time to the first terminal is shown       |
| Bun daemon killed by SIGSEGV                                                                                                          | terminals end or come back as on Node, a new one works, the next daemon is Node, one marker                          |
| Any lost shell, lost text, missing terminal or Bun start after a counted failure that Node does not show fails the chip.              |

**Seen before this was written:** one shortened trial on x64 (53269265334, hourly without the list, one session per arm, 39 s rests): whole app 639.9 MB on Node and
614.3 on Bun at rest, 721.4 and 627.6 after output, 679.5 and 653.2 with helpers. Service alone, three runs per chip, in 53264545572: Node 72 (x64) and 73 (arm64), list 43 and 47 MB.
One trial of part 2 on x64 (53270528146): all steps as on Node except one: without `orca-terminal-host` in the copy Bun opens no terminal at all, Node does.
Going back to the old version was hidden by a tips window on both (driver fixed since).

# More AppImage cases, written 2 January before their counted runs

**Part 2, added:** `orca-terminal-host` missing, and there but not executable (mode 644), in the daemon's copy. Passes when, on both chips, a terminal opens,
the daemon that answers is the copy's Node, and after closing the app and ending the daemon the next start is on Node too and opens a terminal.
Time to the first terminal is shown beside the Node arm with the same damage. A case in which the harm was not in place when the daemon started is invalid.
The run is on an hourly that holds both the AppImage switches and the terminal host check; its commit is checked before the run.

**Part 3, first start from a cold slow disk** (`slow.sh`; x64 and arm64; the daemon alone, from the extracted copy, shipped files of that same hourly):
The copy's files are dropped from the page cache (checked: under 1 MB of the program and of its terminal helper left), the rest of the system stays warm, and the daemon's group may
do 100 reads a second, about a hard disk. The driver waits up to 60 s. 8 rounds of `node bun node2 bun2`, order rotated. Values: start until it answers, and first terminal until its prompt.

1. The app gives a Bun daemon 4 s and then uses Node for that version. So every Bun start must be under 4 s; one at or over 4 s fails the chip.
2. Start, and start plus first terminal: upper end of the 95 % interval of Bun minus Node at or below 10 % of Node or 20 ms, whichever is more.
   The no-change value (as in change 1 above) must lie inside that limit, else unanswered.
   Also shown, not judged: the same at 300 reads a second, 4 rounds.
   In the app other Bun helpers run from the same file and may have read part of it already; here nothing has, so this is the harder case for Bun.

# The repeat of the counted AppImage run, written 2 January before it

Run 53274111090 gave no answer: the app replaced its own file with a newer release on 12 of 20 runners. Same arms, limits, 10 runners per chip, 9 complete ones needed.

1. **One build.** github.com is blocked after the download, so no update can be fetched and none installed on quit. At every app start the AppImage's sha256 and the app's version are
   written down. Another hash, another version than the one named for the run, or a downloaded update makes the session invalid. All sessions of a chip must have the same hash.
2. **First key after 6.5 min:** four presses a session instead of two. The two new rests come after the third memory moment, so no memory reading changes. Mean of the four, same limit.
   Seen before this was written (mixed builds, planning only): no-change half width about 4.3 ms with two presses on x64, about 3.4 expected with four; the limit is 5.
3. **Not started** before it is known why the window's process ends use at about +30 or about +130 MB. What "rest after use" then demands is added here, before the run.
4. A session takes about 42 min instead of 28. Nothing was left out to shorten it: every other wait belongs to a measured state.
