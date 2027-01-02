# Terminal daemon on Bun, Windows x64: rule, written before any counted run

App: hourly v1.4.330-hourly.202612312101 (main 0cf5970aac3d, with #99519), the published installer, unsigned like every hourly. windows-2025, telemetry off, new profiles.
Arms: `node` and `node2` = today's daemon, twice, the control. `bun` = `windows-daemon-v4` on. `bunonce` = bun, but the app remembers the hash of files whose ID, size and times did not change; made by patching the running app, only for "next start" and "after a restart", never decides today's switch.
Every reading checks which program really runs the terminals. Limits never change after the counted run starts. Trials only check the scripts; their numbers are not used. Two trials ran before this rule was committed: the memory and typing scripts passed, so 1 memory and 1 typing runner start with this commit, the rest after the start script has passed its trial. The disk case (no limit) was complete in the first trial.

MEMORY Three arms side by side on one runner, 4 runners, Defender on. States: 0, 1, 5 and 20 cmd.exe terminals, each with its own new profile and daemon. With 0, one terminal is opened and closed if no daemon runs otherwise.
Service = daemon + terminal host + every helper they start (conhost too), not the shells. Two values: private working set (what Task Manager's Memory column shows) and commit (private bytes).
Read 60 s and 30 min after the last terminal opened. Reported beside it: 5 min after 100 MB or more of output, the daemon alone, shared working set.
Difference per runner = bun - mean of node and node2, 95 % t interval. Judged at 30 min, each state:
- PASS = private working set wholly below -5 MB, and commit's mean difference not above the larger of 5 MB and the control's mean |node - node2|.
- FAIL = private working set wholly above 0, or commit wholly above that limit. Anything else = NO CLEAR SAVING. All four states must pass.

START Defender on 2 runners, off 2 runners, 5 rounds each, arms rotated (8 before the trial showed 4.5 minutes per arm and round; changed before any counted start). Before them one start of Node and one of Bun, not recorded, because the first start after an install is much slower. A round = new profile, warm-up (not used), 3 next starts, and one start after the file cache (and Defender's own memory of files) is emptied.
Value = app's first line of code to the first cmd.exe prompt; a PowerShell opened right after it is reported.
(Changed before any counted start: it said PowerShell first, but on this runner that is PowerShell 7, which loads the CI image's own modules for up to 13 s.) Median per runner of the round's difference bun - mean of node and node2 (next start: mean of the three).
SLOWER = that median is above the larger of 100 ms and 3 % of Node, on either runner. The control (node against node2) must stay inside the same limit on both runners, else UNANSWERED. Judged for new profile, next start and after a restart, Defender on and off apart.
Where the time goes: hashing the Bun program, copying it, other files, daemon launch to ready, ready to prompt. A step is the main cause if it covers at least half of the difference; for hashing, `bunonce` must also remove at least half.

TYPING 2 runners, 3 sessions per arm, 120 keys idle and beside another tab printing at 3 and 10 MB/s; the rate really printed is recorded and must be the same for the arms within 10 %. Real window, key press to changed text.
Per session p50 and p95. SLOWER = mean difference over the six sessions above the larger of 3 ms and 10 %, and above the control's. UNANSWERED if the control is above that limit.

DISK Reported, no limit: installed size, both copies in the profile, a hard link in place of the copy with a reinstall while the daemon runs, and NTFS compression.
TRACE Reported: files and processes (Defender's own recording does not start on this runner) between daemon ready and first prompt, on a new copy.

VERDICT ready = memory passes and nothing is slower or unanswered. fixable = memory passes and every slower measure has a main cause with a named change. not worth it = memory does not pass.
A failed session is reported. A harness fault is named and that runner run again once, whole; otherwise missing data leaves its line unanswered.

## Added after typing runner 2 and before the run it describes
On that runner 2 of 3 Bun sessions beside 10 MB/s had one key with nothing drawn for 5 s, and no Node session had one. Those two sessions stay failed, so typing beside 10 MB/s is UNANSWERED by the rule above whatever follows.
STALL check: 2 runners, 6 sessions each of node, node2, bun, bun2, 300 keys per session beside 10 MB/s. A stall = a key not drawn for 1 s or more. While it lasts: is the other tab's output still accepted, does the app's runtime already hold the key, CPU of daemon and app.
REAL BUN FAULT = stalls in 2 or more Bun sessions and in no Node session. NOT BUN ALONE = Node has them too. NOT SEEN AGAIN = none in Bun's 24 sessions; then it stays an open question, not a pass.
Memory runner 3 lost its connection to GitHub and left no data (machine fault); it is run again once, whole.

## Missing daemon: rule, added before its first run
In stall runner 2 one Bun session had a visible prompt and `no live daemon: []`. 1 in about 286 Bun sessions, 0 in about 308 Node.
HUNT: same app version, Defender on, 4 runners of 145 minutes, Bun and Node in turn. One session = new profile, real window, two terminals opened by hand, prompt visible, then the daemon is looked up, and again 3 s later. Kept for each bad session: app log, daemon log, run and pid files with the time each appeared or went, exit code, Windows crash and Defender events, crash dumps.
Each bad session gets one cause, from its own files and not from which arm it was in:
- BUN FAULT = the Bun program crashed, ended, hung or was not ready in time, or only the Bun path of the app failed. One is enough, and it blocks the switch until fixed.
- SHARED FAULT = the cause lies in code or a limit that Node's launch uses in the same way, shown by the log; or the same failure is also seen in a Node session. Reported, and its rate compared.
- SCRIPT FAULT = a live daemon of the right kind was there and the script missed it, or the script did what no user can. Named, and the script fixed.
- UNEXPLAINED = anything else. It counts as a Bun fault if it is only ever seen in Bun sessions.
No bad Bun session: NOT SEEN AGAIN, given with the 95 % upper limit 3/n. That alone does not clear the old session, but the rate is then known.
Runners that end early keep their sessions; the count is what really ran.

## Hard link: rule, added before its first run
UPDATE: two installers (hourly 202612312101 and 202701020401, different Bun programs), 2 runners, Defender on, live cmd and PowerShell terminals on a linked Bun daemon, on today's copied Bun daemon, and on Node. The link is put where the app looks for its copy, so the app needs no change. Cases: update; update with another program already running from the installed Bun file; update with the app left open; downgrade; uninstall, with and without that other program.
LINK RULED OUT = one linked case where the install fails or is blocked, the wrong program is installed, the daemon or a shell ends in an update or downgrade, or something stays behind after an uninstall, unless the copied daemon fails the same case too. A script fault is named and that runner run again once, whole.
Also reported: which path Windows gives for the linked daemon, and whether a write through the link changes the installed program.
Proof that the hunt sees a fault (added before the hunt's first counted run, trial, uncounted): with each failure made on purpose - daemon ended, daemon crashed, no daemon can start, the Bun program cannot start - the session must be marked bad, its kept app log must name the cause, and terminals run by the app itself must be seen. Without that no counted runner starts.
Changed after the first provoked run and before any counted hunt: Bun ends itself after a crash (exit code 3) and Windows then makes no crash event, so Windows' process-exit monitor is switched on for the daemon programs; it records the exit code and who ended the process. "Crash event" counts only such an event or an Application Error about the ended daemon itself, not Defender's audit entries.
Changed after seeing the second provoked run: the proof of a crash is an exit event of the daemon itself (same file path and same start time; these events carry no process number) with an exit code that is not 0. A dump is kept if there is one but not required. The app's own exit event never counts. In-app terminals are shown by Orca's own warning and by a shell with no daemon above it.

Added while batch 1 of the hunt ran and before any of its results were read: about 860 clean Bun sessions are needed (95 % at 1 in 286). Batch 1, plain starts, is expected to give about 670 (26 s per session, half of them Bun). So batch 2 is fixed now: 4 runners of 145 minutes, two at a time, each session going on as the failed one would have, 10 MB/s in the other tab while 60 keys are typed, then the daemon is looked up again; about 350 Bun sessions. Both batches count together. The failed session had stopped at the first look-up, before its load began, so plain starts do repeat the part that failed. A key not drawn for 30 s makes a session bad. Below 860 clean Bun sessions the answer is given with its real limit 3/n, and more runners follow.

Fix branch build (292b86717340, and main aaf38e69eb0a beside it), uncounted, no limit yet: `fixfirst` shows whether each step does what it should (Node while the copy is made, Bun at the next daemon start, a changed copy never runs, an interrupted one is made again). `warm` looks for the cause of the 0.45 s between ask and first output on the first Bun start on a new copy: with no terminal host left over (the daemon's warm-up runs) and with one left over (it is skipped), Bun and Node, with a record of processes, file opens, reads and scans. Their numbers never count.

Lab fault found in the uncounted `why` run (53251843922) and shown on Linux with plain Node and Electron: a timed start pauses the app with --inspect-brk, and that also stops every worker thread of the app before its first line, for good. So in every timed start so far, the counted START runs too, no thread of the app ever ran, in all arms. START's numbers are withdrawn: it is run again with threads let go, under the same limits. The first trials of the fix build (53256312997) had the same fault and say nothing. Each timed start now records how many threads were let go.

`real` on the fix build, uncounted, written before its run. It only chooses how long a launch waits for the copy's check. Five terminals come back at once, then the same after a restart (files out of the cache, Defender's memory cleared), then nothing open and a first terminal asked for at once. Arms: Node, Node again, Bun waiting up to 3 s (today's setting), Bun never waiting (Node this time), Bun waiting as long as it takes. Compared: time to the first and to the fifth answering terminal, the start-program call, and which daemon really ran. The setting with the lowest time to the first terminal in the worst of the three steps wins; if two are within the gap between the two Node arms, the one that leaves more starts on Bun wins. Three rounds per runner, two runners with Defender on and one with it off. These numbers never count towards START.

START results are void, all of them, for Node and for Bun, because `--inspect-brk` froze the app's worker threads. START's limits stay exactly as they were, and it is run again in full under them.

## Running Node daemon moved to Bun while terminals work (fix build), written before its run
Five terminals: 300 lines of history, a slow printer (40 numbered lines a second), a fast one (about 5000 a second), a full-screen program that takes keys, and a half-typed command. The app is closed and opened again; Node without a move runs beside it.
GOOD = the same five shell processes, all 300 history lines once, no gap and no repeat in the numbered lines that can still be read, the full-screen program goes on, is drawn once and takes keys, the half-typed command completes, one daemon and one terminal host left. Anything else in the Bun arm that the Node arm does not show blocks the branch. The longest pause of each program is reported for both.
Failing halfway: the new daemon is ended 0, 15, 30, 60, 120 and 250 ms after it was ready. Wanted: every shell lives and the app works. A lost shell is reported with the moment it happened and what the code had done by then.

## Cause of the late start after a restart with Defender on: rule, added before its run
Known from run 53260564637, both runners: first terminal after a restart, Defender on, Bun with the 3 s limit 20.48 to 21.92 s and 20.34 to 21.12 s against Node, over the limit of 3 %; with Defender off Bun is 0.8 s ahead with the same reads. The start of the Bun program itself is quicker than Node's; the app is already later before it.
CAUSE: fix build, Defender on, 2 runners of 5 rounds, arms in turn: node, node2, bun (as built), bunskip (the check of both files is left out), bunseq (the two files read one after the other), bunexcl (Defender told to leave those two files alone, read as built). Value = first terminal after a restart; also the moment the page has loaded. Median per runner of bun minus the mean of node and node2.
The check is the cause if leaving it out removes at least half of that difference on both runners. It is Defender's scan of the two files if bunexcl removes at least half too, and the reading itself if it does not. bunseq counts as a remedy only if it is inside the limit on both runners. If bun is not over the limit on a runner, that runner answers nothing. None of these arms is a proposal to skip the check or to set an exclusion for users.
