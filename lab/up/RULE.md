# Published 1.4.326 and a build of main on the same profile

OLD: published v1.4.326. NEW: published hourly build v1.4.327-hourly.202612290002, commit 5c5656f888d of main.

One round has three sessions, each with a fresh profile: control (1.4.326 -> 1.4.326), upgrade (1.4.326 -> NEW, then NEW closed
and opened again) and reverse (NEW -> 1.4.326, then closed and opened again). Order rotates. Five rounds for each system.
At the switch a terminal prints without pause, one on screen prints 1,000 lines a second, another 20, two shells are idle and a chat exists.
Rounds numbered 0 are trials of the script and count for nothing.

BLOCKING for a system, if it happens in any upgrade or reverse session and in no control session there:

- a shell has gone or its terminal has another shell;
- a numbered line is missing, repeated or out of order, more than the most seen in one control session (for the terminal without
  pause only the kept scrollback can be checked);
- earlier terminal contents, the chat's history, old messages, listed sessions or search results differ or can't be read;
- the chat, messages or a new terminal don't work after the switch; or the app doesn't open or quit.
  What also happens in control is reported as "same as today".
  Throughput passes if the median over the rounds of (NEW / 1.4.326, median of five bursts of 1,000,000 lines, 300,000 on Windows) is at most 1.10. It is
  inconclusive if 1.4.326's own rounds differ by more than 20% and the median is above 1.10.
  A fault of the script or runner is named, and that round is run once more. Nothing else is rerun or left out.

Added after a trial session repeated 50 lines while reattaching (daemon NEW, app 1.4.326): the moment of reattaching alone, 40 times
for each pairing of daemon and app, on Linux. A pairing with a NEW part is worse than today if its rate of repeats or of misses is
above old/old with a two-sided Fisher p < 0.05; if no pairing is, but one with NEW has 3 or more than old/old, 80 more of each are run.
The first run of this (52438109304) had no other terminal, and the app handed the terminal to a service of its own version, so its
crossed pairings are not used. It is repeated beside a terminal that prints without pause, which was the case when the repeat was
seen. A further run changes the version every time without that load, to check the handover: no line may be missing or repeated.

Settled after the trials, before any counted round: search results are compared as sets, because the order of equal results also
changes in control. If a terminal's kept rows don't reach back to the switch, that is reported as not covered, not as a loss.
Counted rounds are 1 to 5 on ubuntu-24.04, windows-2025, macos-15 (arm64) and macos-15-intel.
Under load the service was still handed over (52439915111), so its crossed pairings are not used either; a chat keeps it in place.
The Fisher rule above is applied to this run, 60 times for each pairing.
The trial's repeat was one block of 50 lines, written every 50 ms; the runs above write 10 lines every 10 ms. Service old and new
with app 1.4.326 are therefore also run 90 times each with blocks of 50, under the same Fisher rule.

Counted rounds on Linux: one block of 50 repeated in 1 of 5 control, 4 of 5 upgrade and 3 of 5 reverse sessions. By the rule above
this is "same as today" (the size is the same), but the rate is not settled: control puts identical files in place, so its app starts
warm and the others cold. All four pairings are run 60 times with every start equally cold and the terminals of the counted rounds.
The same Fisher rule decides: each pairing with a NEW part against old/old, p < 0.05 means worse than today.

The short loop never repeated a block, cold (52450638027) or warm, so it lacks the trigger and says nothing about the rate. Instead the
counted session itself is run up to the check of the fast terminal, equally cold for every kind, 42 times each: control, upgrade,
reverse and new -> new. A kind with a NEW part is worse than today if its share of sessions with a repeated or missing line is above
control's with a two-sided Fisher p < 0.05. Sessions stopped before the check are left out and counted. This is the final run for it.

Before that run started, the arm64 Mac's counted rounds came in: repeats in 0 of 5 control, 4 of 5 upgrade, 2 of 5 reverse sessions.
Control never changes the version, so it can't tell a fault of NEW from one of any version change. A second control is added:
prev, the published 1.4.324 -> 1.4.326. Decision, on repeated or missing lines, Fisher two-sided:

- upgrade above prev with p < 0.05 on Linux (42 each) or on the arm64 Mac (8 each, joined with later equal runs): NEW is worse, BLOCKING.
- otherwise, if prev is itself above control or repeats in at least a quarter of its sessions: an existing fault of any update.
- otherwise: undecided, and more sessions are needed. Any missing line in upgrade or reverse but not in prev or control is BLOCKING.

Intel Mac: in rounds 1 to 5 the hosted machine needed over 120 s to start the app beside the terminal that prints without pause, in
control most often (3 of 5). A runner fault: no verdict from them. Run once more as rounds 11 to 15 without that terminal, with
longer limits and bursts of 300,000 lines. The rest of the rule is unchanged.

Result of 52455838425: upgrade is not above prev on Linux (11 and 9 of 42) or on the arm64 Mac (0 and 1 of 8); control repeats too (9 of
42, 1 of 8). The Mac's sessions emptied the disk cache, so its starts were over twice as slow as in the counted rounds, where 4 of 5
upgrades repeated lines. Rounds 801 to 812 therefore leave the cache alone. Joined with the counted rounds 1 to 5: upgrade above
control and prev together with p < 0.05 is BLOCKING on the arm64 Mac; otherwise it is an existing fault there too.

# Deciding runs (committed before any of their sessions)

Earlier results are known, so they don't count here; they are only shown beside these. The comparison is with prev, the published
update 1.4.324 -> 1.4.326. Each session is one sample: did a numbered line repeat or go missing in the fast terminal?

- BLOCKING on a system if upgrade (1.4.326 -> NEW) or reverse (NEW -> 1.4.326) has a higher rate than prev and the lower end of the
  one-sided 95% interval of the difference (Newcombe, from Wilson intervals) is above zero. A missing line that prev lacks: BLOCKING.
- If the rate is higher by 5 points or more but the interval holds zero, the sessions are doubled once and joined. There is no third
  run: if it is still not clear, the result is "no difference shown", with the size that could have been missed.
- Linux: 84 sessions of each kind. An observed excess of about 12 points is needed; a true one of about 18 is found 4 times in 5 (doubled: 8 and 13).
- arm64 Mac: 40 of each of prev, upgrade, reverse. About 20 observed, 28 true. Doubled: 14 and 20.
- Lines repeated per event are compared too (median, largest). They don't decide by themselves, but a median more than twice prev's
  is reported next to the verdict.
- Separating arms on Linux: before (1.4.326 -> 1.4.327-hourly.202612282301, commit c10de6a259d2) and beforerev (the other way). Of the
  terminal and service sources only #90505 differs from NEW, besides a change to the xterm build. upgrade against before and reverse
  against beforerev, by the same interval, tell whether #90505 raises the rate. This explains a result; it doesn't change the verdict.
- Rounds from 1900 are traced, which changes the timing. They only show which side sends the lines twice.

Added before any session of the arm64 Mac's deciding run (rounds 2801 to 2820 and 2901 to 2920, normal starts, order rotated):

- also BLOCKING there if the median number of lines per repeat of upgrade or reverse is more than 1.5 times prev's.
- before is included as the separating arm (1.4.326 -> the build just before the three PRs), 40 sessions. It explains, it doesn't decide.
- The sizes stay: 40 of each kind, doubled once if in between, nothing after that.

Linux, 84 of each (52479345596): prev 16, upgrade 19, reverse 24, before 22, beforerev 23 with a repeat; no line missing; median 50 lines
in all. upgrade - prev +3.6 points (90% interval -6.8 to +13.8): not blocking. reverse - prev +9.5 (-1.3 to +20.1): in between, so
all five kinds are run 84 times more (rounds 3001 to 3612) and joined with these. All comparisons are then read from the 168. No more
sessions follow on Linux.

# Before and after for the fix, PR 92215 (committed before any of its sessions)

Apps built here from main (cecfebbeed0, "main") and from that commit plus the fix (884d641db0b, "fix"); 1.4.326 is "old".
Sessions are the traced ones above, order rotated. These don't count for the release verdict, and the release runs don't count here.

| kind | first -> second                   | app that opens the terminals | runs on                   |
| ---- | --------------------------------- | ---------------------------- | ------------------------- |
| mup  | old -> main                       | main                         | Linux, Windows, arm64 Mac |
| fup  | old -> fix (old service, new app) | fix                          | Linux, Windows, arm64 Mac |
| frev | fix -> old (new service, old app) | old                          | Linux, Windows            |
| ffix | fix -> fix                        | fix                          | Linux                     |

With "u" (tu-mup, tu-fup) the fast terminal is scrolled up before the app closes, and again as soon as it is drawn.

- Linux: mup until at least 15 of its sessions repeat a block, in lots of equal numbers of mup and fup (first lot 84 each).
- PASS: no session opened by the fix repeats a block, and none lacks a line. One of either is a FAIL, whatever the cause, until explained.
- The fix must also have been needed: at least 10 fup sessions in which output beat the reply and the picture was newer (the reply
  has earlyOutput). Fewer proves nothing, and more are run.
- frev is opened by the old app, which doesn't have the fix: it may repeat as today, but must not lack a line.
- Windows and the Mac: the same PASS for the fix. If main shows no repeat there either, that is said: it then only shows no harm.

Round 4000 of the fix's sessions is a trial of the built apps and the new session kinds. It is not counted, whatever it shows.

Linux, all 168 of each (52479345596 and 52497666534): prev 26, upgrade 44, reverse 44, before 47, beforerev 49 with a repeat; no line missing;
median 50 lines in all. upgrade - prev and reverse - prev are both +10.7 points (90% interval +3.4 to +17.9): BLOCKING by the rule.
upgrade - before -1.8 (-9.7 to +6.2) and reverse - beforerev -3.0 (-10.9 to +5.0): no effect of #90505 shown. No more sessions on Linux.

First counted lot, set before any of it ran. The rule above is unchanged.

- Linux: rounds 4101-4421, t-mup and t-fup, 84 of each; rounds 4501-4610, tu-mup, tu-fup, t-frev and t-ffix, 20 of each.
- Windows: rounds 4701-4810, t-mup, t-fup, t-frev and tu-fup, 20 of each.
- Main moved 152 commits past the builds (eaefb224cf6). None changes a file the fix edits, the numbering, the reattach reply or the queue,
  so the builds of cecfebbeed0 and 884d641db0b are used as they are.

arm64 Mac, 40 of each (52497555474): prev 18, upgrade 14, reverse 16, before 20 with a repeat; no line missing; median 300, 300, 250 and
275 lines. upgrade - prev -10.0 points (-27.0 to +7.8), reverse - prev -5.0 (-22.4 to +12.8): not blocking, and no doubling is due.

arm64 Mac lot, set before any of it ran: rounds 4901-5010, t-mup, t-fup and tu-fup, 20 of each, on the builds of the same two commits.

Results of the first lots (52529081078, 52542124967): Linux PASS (main 27 of 104 repeat, fix 0 of 124). Windows: no repeat in main or fix,
and the race never came up. arm64 Mac: none in main (0 of 20) or fix (0 of 40), race met in 3 fix sessions; one fix session's kept lines
miss the switch, so it proves nothing. The Mac's release run, untraced, repeated in 14 to 20 of 40, so the trace probably hides it there.

Added before any of its sessions: the Mac once more without the trace, rounds 5101-5210, q-mup and q-fup, 20 of each.

- The same PASS for the fix: no repeat, no missing line.
- It counts as proof on the Mac only if main repeats in at least 5 of its 20. Otherwise "no harm shown" is all it says. No further lot.
- Both lots are reported.

arm64 Mac without the trace (52559004266), 20 of each: no repeat and no missing line in main or the fix. Main needed 5, so this is
"no harm shown", not proof. The trace is therefore not what hides the bug there; the reason is not known. No further lot.

# Upgrade check of main with the fix (committed before any of its sessions)

OLD: 1.4.326. NEW: 1.4.328-hourly.202612291701 (65622e4c187), the first published hourly that contains 4a67fbe1bc4 (#92215); signed on the Mac. Full sessions:
upgrade (OLD -> NEW, then NEW closed and opened again), reverse (NEW -> OLD, the same), control (OLD -> OLD).
Linux x64, Windows and arm64 Mac: 20 upgrade, 20 reverse and 5 control on each, order rotated.

BLOCKING on a system, in any upgrade session:

- a numbered line repeated, missing or out of order;
- a shell gone or replaced; earlier contents, chat history, messages, sessions or search results lost;
- a chat that can't answer, a new terminal that doesn't work, an app that doesn't open or quit;
- a leftover process 20 seconds after the last quit: a second terminal service, or a process of the app or profile that the service
  didn't start and that control doesn't leave too (compared by what the process is).
  BLOCKING in reverse sessions as well: a missing line, a lost shell, a leftover process, a chat that can't answer. Repeats and anything
  else in reverse are only reported, because 1.4.326 lacks the fix.
  What control does too is reported as "same as today", except a missing line, which always blocks.
  A runner or script fault is named and that round is run once more; nothing else is rerun.
  Mac: this is also the test of the fix on a signed build. Earlier signed builds repeated in 14 to 20 of 40; none in 20 is what the fix should show.

Result, Linux x64 (52576727949): not blocking. Upgrade 0 of 20 repeated, reverse 5 of 20, control 2 of 5; no line missing; every other step passed; one
service and no leftover after each last quit.

# The published v1.4.327 (committed before any of its sessions)

v1.4.327 (34283ef696c) was published without #92215. NEW: 1.4.327; everything else, and the rule, as in the section above, rounds 6301 on.
Repeats are expected here and are counted, since the fix is not in it; what the run is for is anything else: a missing line, a lost shell, chat,
message or session, a leftover process, an app that doesn't open or quit. Linux first, then Windows and the Mac when their jobs on main end.

Main with the fix on Windows x64 (52576727949): not blocking. Nothing repeated or missing in 20 upgrade, 20 reverse, 5 control; every step passed; one
service and no leftover after each last quit. v1.4.327 on Windows: rounds 6401 on, same rule, started before any result of v1.4.327 was read.

v1.4.327 on Linux x64 (52585439475): repeats after 4 of 20 upgrades and 4 of 20 reverse, control 1 of 5; no line missing, nothing else failed, nothing left
over. So it blocks by the rule on repeats alone. v1.4.327 on the arm64 Mac: rounds 6501 to 6520, 5 of them with control, same rule.

arm64 Mac, main with the fix (52576727949): not blocking. Upgrade 0 of 20 repeated, reverse 12 of 20, control 0 of 5; nothing missing, nothing left over.
v1.4.327: Windows (52588811492) clean, 0 repeated in 20, 20 and 5. arm64 Mac (52596900407, 52600164590): upgrade 11 of 20 repeated (150 to 583 lines),
reverse 14 of 20, control 0 of 5; nothing missing, every other step passed, nothing left over. It blocks by the rule on repeats alone.

# Upgrade check of main with the smaller programs (committed before any of its sessions)

NEW: the first published hourly whose own build commit contains 897dcdf96f6, so also #89158 (8a4ddbab317) and #89457 (08698921d62). It has #92215.
Kinds: upgrade (1.4.326 -> NEW), up327 (1.4.327 -> NEW), each closed and opened again; control (1.4.326 -> 1.4.326). No reverse this time.
Linux x64, Windows x64 and arm64 Mac: 20 upgrade, 20 up327 and 5 control on each, order rotated. Rounds 6601 on.

The BLOCKING list for upgrade sessions of "Upgrade check of main with the fix" holds for both upgrade and up327, repeats included, with the same
treatment of control and of runner faults. Added to it, for the programs that got smaller:

- the CLI: --version, status and terminal list, once through the installed launcher and once through the compiled program itself;
- a plugin: Orca's starter plugin with a worker is created, approved and loaded, its compiled worker answers, and again after a restart;
- the terminal service on Bun (Linux and Windows): on a profile of its own, because the public policy keeps the service on Node. It starts, keeps
  a shell and 300 lines over a restart of the app, and nothing is left over. In the main sessions the service that runs is recorded.
  A failure of the CLI or the plugin that control doesn't show blocks. A failure of the service on Bun is reported at once and compared with
  1.4.327 before it is blamed on the smaller programs; it can't reach users while the public policy keeps it off.
  The Mac's service on Bun is a separate download that hourly builds don't publish, so it isn't tested here.

Round 6600, on the hourly before it, is a trial of the new steps. It is not counted, whatever it shows.

Trial (52621793098), not counted: every new step works; the one failure is the first plugin start after the switch, which ran on Node on both systems.
Orca remembers per update channel that a profile uses the compiled programs, and 1.4.327 to an hourly changes the channel, so the first start goes
without them. A stable to stable update doesn't. Every profile therefore now starts with both channels remembered. Round 6599 tries that, not counted.

Second trial (52624040042): every step passed on Linux and Windows. NEW is 1.4.328-hourly.202612292201, built from facd138da6146d47c8fb1c5fae7709991af3d646,
which contains 897dcdf96f6, 8a4ddbab317, 08698921d62 and 4a67fbe1bc4. Counted rounds: Linux 6601 to 6620, Windows 6701 to 6720, Mac 6801 to 6820.

Linux x64 and Windows x64 (52628638996): not blocking. On each, 20 upgrade, 20 up327 and 5 control: no line repeated or missing, every step passed, the
service on Bun started in all 40, one service and no leftover after each last quit. The window of the fastest terminal (flood) is after the switch in
every session, so it says nothing about the switch. In every main session the old version's Node service kept running, so the build's own Node service was not started.

# The build's own Node terminal service (committed before any of its sessions)

Build: 1.4.328-hourly.202612292201, as above. The sessions above kept the old version's service, so the Node service of this build (#89158 changed it) never ran.

- fresh: a new profile, only this build. 5 on Linux x64, 5 on Windows x64; 3 on the arm64 Mac after 52628747095 has ended.
- idle326, idle327: the old version's service runs with every terminal closed, then this build opens. One of each on Linux and on Windows.

In all: the service is on Node and of this build (process and its own record); with idle, it came by itself, before the session opened a terminal, and the
old one is gone. Then a slow (1 line a second), a steady (20) and a fast terminal (1,000), two more shells and a chat; the app closes for at least 3 seconds and opens again.
BLOCKING, in any session: this build's service doesn't start, is on Bun, or is replaced over the restart; idle doesn't replace the old one within 2 minutes; a line
missing, repeated or out of order in any of the three, or kept lines that don't cover the restart; output that stops while the app is closed; a shell gone or
replaced; earlier contents or chat history lost, a chat that can't answer; a new terminal that doesn't work; an app that doesn't quit; anything left over after 20 seconds.
Run once. A runner or script fault is named and that round run once more; an old service that ends with its own app means idle wasn't reached, and is said.
There is no comparison with an old build: a failure is reported as it is and compared before #89158 is blamed.

Counted rounds: fresh 6901 to 6905 (Linux), 6911 to 6915 (Windows), 6921 to 6923 (Mac); idle 6906 and 6916. Round 6900 is a trial of this new script, not counted.

Trial (52641062243), not counted: no session got as far as a new service, because the script was wrong about when a service starts and ends. Orca starts it with the
first terminal, not with the app; and a service without a terminal ends with its app, so an update never finds an idle one waiting. Changed before any counted session:

- fresh: the service is checked once the first terminals are open.
- idle326, idle327: the old service has one terminal, is kept by this build, and then that terminal is closed. By the code Orca looks again every 5 minutes, so
  BLOCKING is: within 7 minutes, without a new terminal, the old service isn't gone and this build's running. The rest is unchanged. Round 6900 tries it again.

Second trial (52642562926), not counted: fresh passed every step on Linux and Windows. idle327 failed on both because this build took over the old service's live
shell ("Live handover completed") where the script expected it to stay. The counted sessions above always had a chat, and a chat is what kept the old service in all 80
("provider_relays_active"). So an update without a chat replaces the service under live terminals, and no session has covered that. Changed before any counted session:

- idle326, idle327: the old service has a chat and one terminal, is kept, then both are closed. The 7 minutes and the rest are as above.
- hand326, hand327 (added): the old version runs the slow, steady and fast terminal and two shells, no chat; this build is put in place and opened, and takes over while
  they write. BLOCKING as for fresh, over that moment instead of the restart: lines, shells, contents, a new chat and terminal, the old service gone, nothing left over. If the
  old service is kept instead, that is reported with its reason and isn't blocking by itself. Counted: 2 hand326 and 3 hand327 on Linux and on Windows.

Round 6900 tries idle327 and hand327, not counted.

Third trial (52644938597), not counted. idle327 passed every step on both, the old service replaced after about 5 minutes. hand327: this build took over all five live
terminals on both, no line missing or repeated; two things to settle before counting:

- Leftovers: the script reported orca-terminal-host with the live shells. It holds the moved terminals and is meant to stay. The one host that is the parent of the
  session's shell, and what runs under it, is now not a leftover; a second host or anything else still is.
- Windows: the fast terminal had 2,038 kept lines after the takeover, where it has about 5,040 elsewhere (Linux 5,054). Fewer than 4,900 kept lines of the fast terminal, or
  a first kept line later than the app's opening, is counted for every session. In hand sessions fewer than 4,900 is BLOCKING as lost contents, unless
  handold does it too: handold (added) is hand from 1.4.326 to 1.4.327, 2 on each system, only to compare with. Its repeats don't count, 1.4.327 lacks the fix.

Counted: Linux fresh 6901 to 6905, idle326 and idle327 6906, hand326, hand327 and handold 6907 and 6908, hand327 6909. Windows the same plus 10. Mac fresh 6921 to 6923.

arm64 Mac, upgrade check (52628747095): not blocking. 20 upgrade, 20 up327 and 5 control: no line repeated or missing, every step passed, nothing left over.

arm64 Mac takeover, added before any of its sessions and before any result of 52647127471 was read: hand326 in round 6924, hand327 in 6925 and 6926, same rule as on
Linux and Windows, scrollback count included. No handold there: if one of the three keeps fewer than 4,900 lines of the fast terminal, handold is run on the Mac before it is judged.

arm64 Mac takeover, extended before any result of 52648242433 was read: 2 hand326 and 3 hand327 in all, and 2 handold to compare with. 52648242433 has rounds 6924 to 6926
(1 and 2 of them); a second run adds hand326 in 6927, hand327 in 6928 and handold in 6927 and 6928, with the same script. The rule is the same, and in addition:

- History: the kept lines of each terminal are reported. The slow and the steady one must keep every line from the first, and the 300 fixed lines must all be there;
  the fast one at least 4,900. Fewer is BLOCKING as lost contents unless handold loses as much.
- A session in which this build keeps the old service is counted apart. It is neither a pass nor a failure of the takeover.

Takeover results (52648242433, 52648481679, 52647127471): every session took over, nothing repeated or missing, shells the same. Mac and Linux not blocking. The Mac's failed
last step is a script fault: login stands between shell and host, and the one process reported is that host by its recorded id; corrected. Fresh and idle passed everywhere.
Windows: hand327 6919 kept 2,088 lines of the fast terminal, handold 5,037 twice, so it BLOCKS until explained.

Explanation to test, committed before any of its sessions: session-pending-output.ts keeps 2 MiB of a terminal's output while no app takes it and then drops all of it, and the next
attach has only the live 1,000 rows. The file is the same in 1.4.326, 1.4.327 and this build. The short sessions wrote about 2.2 MB and more, the full ones about 1.9 MB.
Kinds, rounds 6931 (Linux) and 6932 (Windows), one each: handold-long, hand327-long and fresh-long (no update at all), the app closed at least 75 seconds.

- Confirmed if handold-long and fresh-long keep fewer than 4,900 lines of the fast terminal too: the loss is then "same as today" and doesn't block this build.
- If handold-long keeps 4,900 or more on Windows, the explanation is wrong and the block stands.
- Missing or repeated lines within what is kept, shells and leftovers are judged as before.

Test of the explanation (52652936888): confirmed. Fast terminal kept, Linux and Windows: handold-long 2,255 and 1,788, hand327-long 2,305 and 1,938, fresh-long 2,005 and 4,538.
Every step passed, nothing repeated or missing within that. The loss is the same as today, so the Windows takeover isn't blocking. Slow and steady terminals kept every line.

## Output kept through a takeover (PR 94242)

Committed before any of its sessions. main is c5c172e05bc, the fix is 30b86a3e924, one commit on top of it, so #93676 and #94047 are in both. Each is packed twice, as
1.4.327-lab.<side> and 1.4.327-lab.<side>2, the same but for the version number, so the second one finds the first one's service outdated. The old service must have the change
too, so main goes to main2 and fix to fix2.

A session: 1 or 20 terminals with a printing program, no chat; the app quits; each program writes 90,000 numbered lines (3.2 MB) at once and then 20 a second; the second version is put
in place and opened and takes over; after 25 seconds the programs end, every terminal is read, the app quits, and the service is measured again 20 seconds later.
"same" is main without an update: what a reopening keeps when there is no takeover.

The overflow flag is read, not inferred: the app's connection to the service is watched, and overflowed and the presence of overflowTail in each takePendingOutput reply are
recorded with the terminal they belong to. The flag comes from the old service through the handover file: 20 lines a second can't fill 2 MiB afterwards.

Counted: Linux x64 and Windows x64 5 rounds of main and fix with 1 and with 20 terminals, arm64 Mac 3 rounds; same with 1 and 20 in one round per system. The order changes from round
to round. Round 7000 on Linux and Windows is a trial of this new script and isn't counted; if a session there ends early or lacks the flag, nothing counted starts.
A session counts for the history when all its terminals are flagged as overflowed and the new service took over. One that stops for a runner or script fault is named and
run once more.

The fix passes when, on every system and with both sizes:

1. History: every terminal in every fix session keeps at least 4,900 lines, or at least 95% of the fewest "same" keeps if that is fewer. And main keeps fewer than that; else the test can't show
   anything and says so.
2. Lines: none missing, repeated or backward within what is kept, the last one written is the last one kept, no shell gone. In main too this is reported.
3. Every fix session takes over. One kept old service, or one failed takeover, that main doesn't have is a failure.
4. Reopening, from starting the app to the first terminal being drawn: the median over the rounds of fix minus main is at most 300 ms with 1 terminal and 1,000 ms with 20.
5. Memory of the service while the app is closed, before the update and again after it: the median of fix minus main is at most 10 MiB with 1 terminal and 40 MiB with 20
   (resident size on Linux and Mac, private bytes on Windows). The size right after opening is reported, not judged.

If main's own rounds differ among themselves by more than twice a limit in 4 or 5, that number is called undecided and isn't a pass.

Run 52656461807 (fix 30b86a3e924): cancelled because the PR's head changed, not judged. It was cancelled during the trial, before any counted session had started, and
no value of it was read. The head is now 14f24ce171aad9c37739b2a407556f2e15b6bf5a, two commits on the same main c5c172e05bc: kept output is handed over in its two parts, and leftover
handover files are deleted. Everything is built and run again from the start, trial included. The rule above is unchanged.

Run 52660872568 (fix 14f24ce171a): the trial failed on Linux and Windows, no counted session ran. Cause: the script. It began to watch the app's connection only once a
page existed, and in four of the six 20-terminal sessions the first terminal had been read by then (same on Linux; main, fix and same on Windows, so not the fix's doing).
The service clears the flag at that read, so 19 of 20 terminals were flagged. All sessions ran to their end. Their values were read while looking for the cause; they are
a trial's and count for nothing.

Changed in the script, not in the rule: the watch starts right after the launch, before the first read; the judge names every value the rule needs that a session lacks (the
flag of each terminal, an answer to every read, the lines of each terminal, the four numbers, the takeover count, the shells) and keeps such a session out of the medians.
Counted rounds start only if all six trial sessions on both systems are complete. A counted session that is incomplete is treated as a script fault: named and run once more.

Run 52666882720 (same commits): the trial failed again on both systems, no counted session ran. The 1-terminal sessions were complete; every 20-terminal session (main, fix and
same) had one read without a recorded answer, so it isn't the fix's doing. Cause: again the script. Its watch in the app ignored data that arrived while no read was waiting but kept
the unfinished line from before it; when another reply was cut there, the rest was glued to the next answer, which was then lost. Reproduced with the watch's own code.
The cause given above for run 52660872568 was therefore wrong, or at least unproven: here the watch was in place 2.2 to 6 seconds before the first read in all six 20-terminal
sessions, before any window or connection, and a flag was still missing in five of them.

Changed in how the flag is read, not in the rule: the app is no longer watched. While it is closed, after the memory was measured and before the second version starts, the old
service's own memory is read through Node's debugger (service-state.mjs): each terminal's overflowed flag and the size of its two kept parts. No request goes to the service, so
nothing is taken or cleared, and the packages are the same unchanged ones. This replaces the paragraph that begins "The overflow flag is read": overflowTail in a reply is no longer
recorded; what the fix hands over is judged by the lines kept (1 and 2). Looking makes the service collect garbage. It happens at the same moment in main, fix and same, but
the memory after the update isn't touched by it in main and fix, since that is another process.
Checked beforehand on Linux with the packaged service of both builds, 20 terminals: 18 overflowed read true, one with 0.4 MB and one with 1.6 MB read false, two looks were equal, and
the service then still gave its flag and unbroken lines.

Next is a trial alone, with the packages of run 52666882720, whose commits are compared before use. Counted rounds start only after it is complete and only by a separate push.

Written while run 52672706257 was still going and before any of its values was read. The look makes the old service collect garbage just before the takeover, in main and fix
alike. That may make the takeover, and so the reopening, look faster than it is for users. Run 2 of the trial (round 7001, arm64 Mac, Linux, Windows) therefore takes, on one
machine per system, 20 terminals with and without the look: main, main without, fix without, fix. It is also the first time this script runs on a Mac.
If in either build on any system the two reopen times differ by more than 500 ms (half the limit), the counted reopen times on every system come from sessions without the look
and the flag from separate sessions with it. One pair can miss a shift smaller than the noise between sessions; if the noise is that large, the separate sessions are used too.

Changed in the rule, before any counted session: how reopening (4) is decided. Trial values had been seen by then and are the reason: on Windows with 20 terminals the two failed
trials gave main 14,334 and 6,957 ms, fix 6,864 and 8,487 ms. Main's own rounds already differed by more than twice the limit, and a range only grows with more rounds, so
the old undecided clause could not have been met by measuring more. No value of runs 52672706257 and 52673623317 had been read. The limits stay 300 ms with 1 terminal and
1,000 ms with 20. On every system and with both sizes:

- For each pair the difference fix minus main is taken, and from the differences the 95% interval of their median (sign test: order statistics, at least 6 pairs).
- Pass: the whole interval is at or below the limit. Fail: the whole interval is above it. Everything else is undecided, which is not a pass and blocks the merge.
- At least 6 pairs on every system, also the Mac. The number is fixed before the counted run from the trials, so that an identical copy of main would pass with a chance of at
  least 90%, and isn't raised afterwards.
- The two sessions of a pair run on the same machine; which goes first alternates; the pairs are spread over several machines. The interval treats pairs as independent, which
  pairs on one machine are not quite.
- No session is left out for being slow, on either side.

The undecided clause at the end of the rule now covers memory (5) only. History, lines, takeovers and memory are unchanged.
Also reported, not judged: the parts of a reopening in ms after the start of the app: its process, its first window, the start of the new service, the takeover's end (from the
new service's start to the app's line that it is complete), and the first terminal drawn. They come from the service's pid file and the app's unchanged log.

Trials 52672706257 (Linux, Windows) and 52673623317 (with a Mac): complete, all 24 sessions. Without the look the Mac's fix session took 1,783 ms longer, over the 500 ms set
before, so counted reopen times come from sessions without the look on every system, and flags from separate ones.

Changed in the rule, before any counted session: memory (5) is decided like reopening, by the 95% interval of the median difference, limits unchanged at 10 MiB with 1 terminal
and 40 MiB with 20, both before and after the update. Trial values had been seen and are the reason: on the Mac main's own two sessions with 20 terminals held 124.8 and 204.2 MiB,
79.4 apart, just under the 80 at which the old clause says undecided; more rounds only widen a range. No undecided clause of the old kind is left.

Next is a trial, not counted, for two questions. How much do identical builds differ: main, a second main ("copy") and the fix as triples on one machine, the order rotating.
And where does the fix's extra time go: the reopening is split by marks (watch.mjs) in all sessions alike: the app's own milestones (ORCA_STARTUP_DIAGNOSTICS), the start of the new
service, writing the handover file (export asked to answered), reading it and rebuilding the terminals (import asked to answered), each terminal's first full read, the data
reaching the window, and the first drawing. "same" shows what the same lines cost without a takeover.
Two more moments are recorded for information: "right", when the visible screen is unbroken and at most a second behind what was written, and "typed", when a key pressed
after the first drawing reaches the program. The judged value stays the first drawing. The marks run in main and fix alike but are not in the earlier trials, so their times
aren't compared with those. A smoke test on Linux comes first, so that a fault of the marks costs no Mac.

Smoke test 52676750147 (Linux, five sessions): all marks were recorded, nothing judged. The trial itself: 2 Macs and 2 Windows machines, and one Linux machine beside them; on each three
triples with 1 and with 20 terminals, all without the look, and one "same" of each size. Over two machines main comes before the fix three times and after it three times.
Not counted: it can't pass or fail the PR, whatever the judge prints for it.

Trial 52679458516: complete, 100 sessions. Two identical builds differed in reopen time by up to 3.7 s on the Mac and 1.1 s on Windows, by more than the limit in 3 of 6 pairs with
1 terminal on both.

Changed in the rule by the lead, after trial data had been seen and before any counted session: what is judged in reopening (4). Reason: with identical builds that far apart no realistic
number of pairs can decide the full time. Judged is now the sum of the parts that handle history, plus drawing: writing the handover file, reading it and rebuilding the terminals, the
visible terminal's data from asked to delivered, and from there to the first drawing. Limits (300 and 1,000 ms) and the interval rule are unchanged.
What it leaves out: the start of the app and its window, the start of the new service, and the waits between the parts. So two guards:

- The full reopen time is still measured in every session. If its whole 95% interval lies above the limit, the fix fails, whatever the parts say.
- The rest (full time minus the judged parts) is compared too. If its whole 95% interval lies above 0, the fix has made something outside the parts slower; its median is then added to
  both ends of the judged interval before that is compared with the limit. Work can't move out of the measured parts unseen.

Memory on the Mac before the update has two states with 20 terminals, in all builds: 123 to 127 MiB or 199 to 211 MiB. Trials so far: main and copy 5 of 12 in the higher state, the fix
2 of 6. Why isn't known. Because two states can hide a difference, it is compared within each state there: the medians of fix and main differ by at most 40 MiB in both, and the fix isn't in
the higher state more often than main by more than chance (one-sided exact test, 5%). Everywhere else memory is judged as before.

Trimming is dropped (PR 95083, run 52710172677). The PR now has a third commit instead: hidden terminals pause their replay while one on screen attaches.

Changed in the rule by the lead, before the next trial: the full reopen time as a guard also covers all terminals together. "All terminals" is the moment the last of them has its data: its
pane's first data, or, for a pane that asked for none, the first full read of its output. If the whole 95% interval of that difference lies above the limit (300 or 1,000 ms), the fix fails.
On the data of trial 52679458516 (old fix, seen before this was written) it was 1,044 ms on Linux, 709 on Windows and 2,013 on the Mac in the median with 20 terminals.

Changed in the script: the terminal on screen is the newest of the 20. It was the oldest, which the app also attaches first, so earlier trials flattered main and fix alike. Every terminal prints its own
letters, so a line in the wrong terminal is counted as an error. The judge now has the history parts, both guards and the two memory states of the Mac (split at 165 MiB); it checks itself with made-up
values at every start. A state seen in only the fix has nothing to be compared with and is undecided.

Rows, for what the new order could break; one session of 20 overflowed terminals each, Linux and Windows. All must pass on the fix:

- typed: 40 marks typed as soon as the terminal on screen is drawn arrive complete, in order, and only there.
- switch: right after the first drawing one hidden terminal is opened and 120 ms later another; it is drawn, and the marks typed there arrive only there.
- quit: the app quits right after the first drawing and is opened again.
- again: the same, but another version is put in place in between, so a second takeover follows.
- agent: four hidden terminals with Claude's titles, two working and two idle. The status is read from the first moment on; it ends as it was before. Also run on main, to compare what is seen on the way.

After each: every terminal has at least 4,900 lines without one missing, repeated, out of order or from another terminal, up to its last; every shell lives; one service runs, a new one.

Run 52720631393 (main 0c4f7be0ec5, fix 60913468b28), trial on Linux and Windows and the rows: all 80 trial sessions complete. typed, switch, quit and again passed on both systems. The agent row
failed on main and the fix alike, with the same values: it expected "working" to have stayed as it was before the quit, but a silent agent had dropped to idle by then and its title says working
again after the reopening. It also read the status only after the tabs were back. Changed before its second run: the status is read through the handle known from before, from the first moment on; an
agent whose title says idle must never be anything else, one whose title says working may be either, and both must end as running agents. The other rows aren't run again.

Next trial, written before any of its sessions. main is fc5a6e16a1a, the fix e93004a862e, one commit on top. New in the fix: terminals opened one after another share one pause, at most 1 s in every 5,
because a restore has 5 s in all and then shows only the short screen; and histories deeper than 5,000 rows never pause, because main saves those one at a time (PR 94718).

Limits are unchanged. If only the guard for all terminals fails, nothing is tuned towards it and no counted run starts; the lead decides from the numbers. Reported next to it, judged by no limit:

- Rows that came back in each build, and the time per MiB of their text from the first terminal asked for to the last fed. main drops history, so it has less to do.
- Until every terminal is fed: the longest time the app's own thread and the window's thread were held (a 5 ms timer; anything above 25 ms), the time from the press of a key, one every 100 ms, until
  the program has it, and from the writing of a line until it shows (looked at every 20 ms).

New case, 20 terminals of 40,000 lines (1.4 MB) each, which main's service keeps whole too. There the fix must not be slower: it fails if the whole interval of all terminals lies above 0. An
interval that includes 0 says only that no slowdown was shown, so it is given with its width.

New row, several: twelve hidden terminals are opened one after another, 300 ms apart, right after the first drawing. In all rows on the fix the app's log must hold no restore that ran out of its 5 s.

For the counted run, set by the lead and written while the trial 52738515849 was still building; the head is the one measured there or a later one named before the run.

- Output that fits (20 terminals of 1.4 MB): PASS only if the upper end of the interval of all terminals is at most 300 ms, FAIL if the lower end is above 300, else undecided, which blocks. The
  terminal on screen keeps its own limit. If the trial shows that this needs too many pairs, the number goes to the lead; the limit stays.
- Memory before the update, Linux, 20 terminals, is compared by state like on the Mac, split at 200 MiB. Reason: of 27 sessions so far 2 of 18 of main and its copy held 175 or 176 MiB and all others 221 to
  233, so a rare low one decides the interval. Seen before this was written; none of those sessions counts. Both states: medians at most 40 MiB apart, and the fix not in the high one more often by more than
  chance (one-sided exact test, 5%). 36 rounds of main, copy and fix that end before the update (closed); main and copy are the same build and form the baseline together. If main is low in 1 of 6, a
  fix that never is fails 93 times in 100; if main is low in only 1 of 9, clearly less often.
- Memory before the update, Windows, 1 terminal: the old rule with 15 pairs. With the 40 sessions seen so far an identical copy passes 98 times in 100 with 15 pairs, 61 with 6.
- Memory while the app is open gets a row of its own; its limit is written here before the counted run, from the same terminals without a takeover.

Memory of the open app (memory.mjs), to find out what the 27 MiB more of the service are; judges nothing. 20 terminals, with loss (90,000 lines) and with output that fits (40,000), after a takeover on main
and on the fix, and on main reopened without one. Every 10 s for 3 minutes the service's memory; then what it still holds of the kept output and its heap after a forced collection; the app's processes;
the same once the app is closed again.
Asked for by the lead before the run: the settled value (median of the samples from 150 s on, up to 200 s) and the value held after a forced collection are looked at separately, and the peak is reported with
the time until the service stays within 10 MiB of where it settles. It is therefore sampled every second for the first minute, from the new service's start.

Memory run 52741992292: 8 of its 24 sessions, 7 of them on Linux, stopped because the script looked for the new service before the old one had gone. It waits now; the takeover sessions on Linux run again, three
rounds. The complete ones stay.

Mac trial, one machine, 20 sessions, on the same commits: tests the measurement and the judge for the two memory states; too few pairs to decide anything.

Counted run on Linux and Windows, plan in counted.json (4 Linux and 8 Windows jobs, at most 6 at once). Written while the Mac trial and the second memory run were still going; it starts only after both and after
the lead's word. The Mac's plan and the two limits still missing below are added before it starts. Only its own sessions count. Fix and main of a round run on the same machine, in alternating order.

| case                                           | Linux                           | Windows                         |
| ---------------------------------------------- | ------------------------------- | ------------------------------- |
| 20 terminals, output that fits                 | 12 pairs                        | 65 pairs                        |
| 20 terminals, with loss                        | 12 pairs                        | 12 pairs                        |
| 1 terminal, with loss                          | 12 pairs                        | 15 pairs                        |
| before the update only, 20 terminals with loss | 36 rounds of main, copy and fix | 36 rounds of main, copy and fix |
| memory of the open app                         | 8 pairs                         | 8 pairs                         |

- Memory before the update on Windows, 20 terminals with loss, is compared by state too, split at 150 MiB, on the same terms as Linux. Reason: in trial 52738515849 the 18 sessions held 98 to 104 or 192 to 220 MiB, in
  every build. None of them counts. On Linux the two states are now 175 to 177 and 262 to 287 MiB; the split stays 200.
- Output that fits: 300 ms, counted from the start of the app, as before. The time from the first terminal asked for to the last fed is printed as information only. If 65 pairs end undecided, that is the result.
- Memory of the open app, 20 terminals: the fix with loss against main without loss, which restore the same rows. Two values, each by the 95% interval: settled, and after a forced collection. Limits: 40 and
  10 MiB. The peak and how long it lasts are recorded.
- Recorded, no limit: slowest key and longest block of the app's and the window's thread, the fix with loss next to main without loss. A single key over 500 ms with the fix and none with main is looked into before
  anything merges.

Added before the counted run, with trial data seen (52759969634 and 52759699126); the limits follow from what a user has of them:

- Settled, 40 MiB: 2 MiB for each of 20 terminals, about 4% of the 1 GB the app and its service use together there. Less than that nobody can tell on a machine that runs 20 terminals; it is the limit the closed
  service already has.
- After a forced collection, 10 MiB: this is what never comes back, and an update repeats it. It is a quarter of what the service could keep by mistake (2 MiB for each of 20), so one that holds the
  output of six terminals or more fails.

macOS, 6 jobs, at most 2 at once, in a run of its own:

| case                                                          | macOS                           |
| ------------------------------------------------------------- | ------------------------------- |
| 20 terminals, output that fits                                | 80 pairs                        |
| 20 terminals, with loss                                       | 15 pairs                        |
| 1 terminal, with loss                                         | 12 pairs                        |
| before the update only, 20 terminals with loss, split 165 MiB | 36 rounds of main, copy and fix |
| memory of the open app                                        | 9 pairs                         |

- Output that fits, on macOS only, decided by the lead: the whole time from the start is too noisy there (a second main was up to 6.3 s off the first), so the judged time is the span in which code of the
  change runs, limit 300 ms as elsewhere. PASS if the upper end of the interval is at most 300. The whole time is given with its interval, marked as too noisy to decide.
- The span: from the request to the old service to hand over until the app has moved to the new one (listing old handover files, writing, reading and rebuilding), plus from the first terminal asked for until
  every terminal has its data in the window and the one on screen is drawn (replays and the pause). Between the two the app starts its window, and no code of the change runs. One thing of the change
  runs before the first stretch: the new service lists its folder once at its start (0.02 ms in 200 tries locally). The start of the service itself varies by up to 1.5 s, so the span isn't widened over it;
  the listing is timed in each session instead and added. Hidden terminals aren't drawn, so "in the window" is their end; the change has no code there.
- 80 pairs: from the 11 differences between equal builds, or around their median, in both Mac trials an identical copy passes 90 times in 100.
- Memory by state: main and its copy are the baseline together, now on the Mac too, from the sessions that end before the update.

Longest time the window's thread is held, 20 terminals, all systems, both cases: from the drawing of the first terminal, when a user can type, until the last is fed. The fix may hold it at most 100 ms longer
than main, by the upper end of the interval: a key answered within 100 ms feels immediate, so one block that much longer is the least a user can notice. Before the first drawing there is nothing to type into;
that part is printed only. The app's own thread stays recorded.

Added on the lead's word before the first counted round, no counted session seen:

- main is 18b38bac74d8bc4e4ffba060f612f9b5714546bb, the fix 97468c5a57b662ebfc40a2a0a22b54803d80171b, four commits on top of it. That head is the one that merges; the seven rows run again on it on
  Linux and Windows, after the measuring jobs.
- New in the fix since the trials: writing the handover file has a time limit, 3 s with the kept output and then 8 s without it. The longest write in the trials was 859 ms, so the limit shouldn't act here; if it
  does, the kept output of that session is missing and its rows fail.
- The new service's folder listing stays outside the span only while it is as short as the local tries say. The same listing is timed in every counted session with a takeover, on all three systems, at its end (the
  sessions that end before the update have none). If the 95th percentile (nearest rank) on a system is over 10 ms, or a session lacks the value, "20 terminals, output that fits" has no answer there, and that
  is not a pass.
- macOS runs in two stages, at most 2 jobs at once. First the 15 pairs with loss, 12 with 1 terminal, 36 short rounds and 9 for the open app's memory, in 4 jobs. The 80 pairs with output that fits, 4 jobs,
  start only if every judged row of the first stage passes. Undecided is not a pass, and no pairs are added afterwards. The order within the rounds was dealt out again for this split.
- The longest window block keeps its limit of 100 ms on all three systems, also if the Mac fails it.
- At most 6 Linux and Windows jobs and 2 Macs at once.

## Old and new services on either side (2026-12-31)

Written before any of these sessions. Earlier results are known and are named where they shaped a limit. main is 8baae63730b, the fix 97b70073d89 (#94242 with that main merged), v329 the released v1.4.329 as downloaded.
Linux and Windows. No macOS.

Every session: 20 terminals, the app closed, 90,000 lines (3.2 MB) in each, then the app opened again in another version. "old+new" names the service that hands over and the one that takes over; "main" and
"fix" alone are a build followed by a second package of itself.

| cells                                                        | sessions per system |
| ------------------------------------------------------------ | ------------------- |
| main, fix                                                    | 12 rounds, paired   |
| v329+main, v329+fix, main+fix, fix+main, main+v329, fix+v329 | 3 each              |

Loss. Each cell with the fix is compared with the same cell with main in its place: v329+fix with v329+main, main+fix and fix+main with main, fix+v329 with main+v329, fix with main. It fails if

- one terminal keeps over 50 lines (a screen) fewer, unbroken up to its last line and from before the reopened app asked for its first terminal, than the worst terminal of the other cell; the other cell's worst is
  what a user can lose today;
- it holds a repeated, misplaced or foreign line where the other holds none, or a shell or its last lines are missing;
- in fix alone, a terminal has a gap or under 4,900 unbroken lines. In the other cells one side doesn't know the kept output, so no gain is expected.

Time, fix minus main, 95% interval of the 12 pairs. PASS if all of it is within the limit, FAIL if all of it is above, otherwise UNDECIDED, which is not a pass:

| time                                                               | limit    | reason                                                                                                                                  |
| ------------------------------------------------------------------ | -------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| takeover itself, from asking for the export to the import's answer | 500 ms   | input is held then, but the app is still starting. Known before: median +374 ms on Linux and +300 on Windows, so it isn't a blind limit |
| history and drawing; visible terminal drawn                        | 1,000 ms | as before                                                                                                                               |
| all 20 filled                                                      | 1,000 ms | the normal limit the lead set after the last run. Known before: 616 to 1,032 on Linux, 489 to 1,643 on Windows, so it may well not pass |
| longest window block after the first drawing                       | 100 ms   | as before; it was undecided on Linux (54 to 104)                                                                                        |

A session that stops for a reason outside Orca is repeated once. No added rounds, no changed limits. A FAIL in any row, or loss that main doesn't have, ends this and goes to the lead.

First a trial of one round of the six mixed cells per system, not counted, because the script never ran with a released version. Its packages are used for the counted run.

Changed after the trial 53036361147 (one session per mixed cell, not counted; on Linux all six went through without a lost shell or a wrong line, Windows was still running): the lines are counted from before the
reopening only. Every terminal prints 20 lines a second until the end, so the whole number grew with the length of a session, by 94 lines between sessions of the same kind, more than the 50 allowed.

## History kept when a terminal prints during the attach (2026-12-31)

main 3d109ab33f96 against main plus the fix 373aae7bf3a9, which doesn't contain the kept-output change. Sessions as above with output that fits (`fit`), 12 per build and system, alternating.

Reason: main 8baae63730b brought back 6 terminals with about 1,900 to 2,000 lines instead of 5,050 in 3 of 7 Linux sessions.

- PASS: in all 12 sessions of the fix every one of the 20 terminals has at least 4,900 unbroken lines up to its last one, no shell is dead and no line is repeated, misplaced or foreign.
- FAIL: anything else in a finished session of the fix.
- UNDECIDED, which is not a pass: fewer than 3 of main's 12 sessions show a short terminal, so the run could not have shown the fix working.

Judged per system. A session that stops for a reason outside Orca is repeated once. No added rounds.

## The update from v1.4.329, and what a restart brings back (2026-12-31)

Same packages and output (`fit`) as the section above. Linux: 12 sessions each of v329+main, v329+fix and main+v329. Windows: 12 of v329+fix.

- v329+fix passes if every terminal of all 12 sessions has at least 4,900 unbroken lines, no shell is dead and no line is repeated, misplaced or foreign; anything else in a finished session is a FAIL. On Linux it is
  UNDECIDED if fewer than 3 of the v329+main sessions show a short terminal. Windows has no such reference here; the earlier run showed the fault there.
- main+v329 tells whether v1.4.329's app has the fault: no if all 12 are clean.

`reopen`, Linux, 8 sessions of main and 4 of the fix: after the reading, the app is quit, opened again in the same version, quit, and updated to the other package, and every terminal is read each time. The saved history is
intact if every terminal that came back short has at least 4,900 unbroken lines after the restart and after the update. If one is short at both, the loss is permanent. Without a short terminal in the 8 main sessions the
run says nothing.

A session that stops for a reason outside Orca is repeated once. No added rounds.

## Kept output once more, with the history fix in main (2027-01-01)

main 87963dc8e9d1 (it has #100348) against the PR at 10e541b052d2. The lead asked to repeat the failed and the undecided rows: loss in fix alone on both systems, the window block on Linux, and the visible terminal drawn and all 20
filled on Windows. Sessions as in "Old and new services on either side", 3.2 MB per terminal, only `main` and `fix`, 12 pairs per system, the order within a pair alternating.

Rules and limits are those of that section, unchanged: in fix alone every terminal needs at least 4,900 unbroken lines and no gap; time by the 95% interval of the 12 pairs, UNDECIDED is not a pass. All time rows are judged
again, because the code is new, and only these sessions count, not pooled with the earlier ones. The mixed cells are not repeated.

A session that stops for a reason outside Orca is repeated once. No added rounds.

## Release check: v1.4.329 to main 508d2810a541 (2027-01-01)

The update every user takes next, with the history fix (#100348). `v329+main`, output that fits, 12 sessions per system, 20 terminals each, all printing 20 lines a second before, during and after the update.

- PASS, per system: all 12 sessions finished with 0 dead shells, 0 terminals under 4,900 unbroken lines up to their last one, and 0 missing, repeated, misplaced or foreign lines.
- FAIL: anything else in a finished session. Then v1.4.329 to v1.4.329 runs in the same lab before main is blamed.
- A session that stops for a reason outside Orca is repeated once; until then that system is UNDECIDED.

## Kept output, the full comparison with more pairs (2027-01-01)

main 87963dc8e9d1 against the PR at 10e541b052d2, packages of run 53084754037. The lead asked for the full comparison once more with the same limits and enough pairs for the three undecided times.

Cells: main and fix with 72 pairs per system, the order within a pair alternating, and the six mixed cells with v1.4.329 with 3 sessions each. 3.2 MB per terminal, 20 terminals.

Why 72: drawn again from the 24 pairs of the two earlier runs, 72 pairs settle "all 20 filled" in about 99% of the draws on Linux and 95% on Windows, where it then is usually a FAIL, and the window block on Linux in
82%. 48 pairs settle 93%, 78% and 56%.

Rules and limits are those of "Old and new services on either side", unchanged, with 72 in place of 12: PASS if the whole 95% interval is within the limit, FAIL if all of it is above, otherwise UNDECIDED, which is not a
pass. Only these sessions count. `node pairs-judge.mjs --rounds=72 <dirs>`.

Nobody looks at times before the run has ended, and it isn't extended after that. A session that stops for a reason outside Orca is repeated once, its pair with it.

## Kept output on macOS (2027-01-01)

One Apple silicon CI runner, packaged app, main 87963dc8e9d1 and the PR at 10e541b052d2, 20 terminals with 3.2 MB each. Three sessions each of `fix` (this PR to itself), `v329+fix` and `main` (main to itself, the
comparison), in rotating order. The lead's rule:

- every session: 0 dead shells, and no repeated, misplaced or foreign line;
- `fix`: every terminal has at least 4,900 unbroken lines and no missing line;
- `v329+fix`: no terminal is shorter than on main. v1.4.329 doesn't know the kept output, so lines are missing here as on main. As in the other sections, lines are counted from before the reopening, and shorter means
  over 50 lines (a screen) fewer than main's worst terminal.

PASS if all of it holds in all nine sessions, FAIL otherwise. Times are reported, not judged: three sessions are too few. A session that stops for a reason outside Orca is repeated once.

## Ordinary updates, without overflow (2027-01-01)

main 87963dc8e9d1 against the PR at 10e541b052d2, packages of run 53084754037, output that fits (1.4 MB per terminal), 20 terminals, 24 pairs per system, the order within a pair alternating. The lead's question: does an
update slow down when no terminal passed 2 MiB?

- Limits as in "Old and new services on either side": takeover itself 500 ms, history and drawing, visible terminal drawn and all 20 filled 1,000 ms, window block 100 ms. PASS if the whole 95% interval is within the
  limit, FAIL if all of it is above, otherwise UNDECIDED.
- "Measurably slower" is said of every time whose whole interval is above 0, also if it passes.
- Loss as there: in the fix every terminal has at least 4,900 unbroken lines and no gap, no shell is dead.

`node pairs-judge.mjs --rounds=24 --fit <dirs>`. A session that stops for a reason outside Orca is repeated once, its pair with it. No added rounds.

Added before the run started, by the lead. The ordinary case is one result for the user. It passes if

- no time is past its limit: every row above is PASS, and loss is PASS;
- the takeover itself, the visible terminal drawn and all 20 filled are not measurably slower: their interval includes 0 or lies below it;
- the window block is reported with its interval. Up to about 30 ms more (the median) is accepted if the visible terminal is drawn sooner in the same run, which means its whole interval is below 0. Above that the lead
  judges again.

Run now with up to 8 machines beside run 53094458146. No further jobs are started while PR checks wait for machines.

## Kept output on macOS, signed builds (2027-01-01)

The run above could not answer v1.4.329 to the PR: its ad hoc signed build can't replace a signed release's launchd service. Here every build is a signed and notarized one.

- `v329`: release v1.4.329. `hourly`: v1.4.330-hourly.202701010501, main at 1680d349b764; it contains 87963dc8e9d1 and #100348, and in `src/main/daemon` it differs from the PR only by the PR's own changes.
- `a` and `b`: two adhoc builds of the PR at 10e541b052d2 with different versions. The job reads every build's commit from its release and stops if one is wrong.

One Apple silicon CI runner, 20 terminals with 3.2 MB each, three sessions each of `v329+hourly`, `v329+a` and `a+b`, in rotating order. Policies as in the other sections, so the service runs on Node.

A session counts only if launchd runs the service on both sides (its pid is that of a `com.stablyai.orca.terminal.*` job in `launchctl list`), on Node, and the old service has gone. Which service ran is recorded for each side. If
the launchd service doesn't take over, that is the result: no workaround.

- every session: 0 dead shells, no repeated, misplaced or foreign line, and no line missing among those written after the new app opened;
- `v329+a`: no terminal is shorter than with the hourly: lines from before the reopening, not over 50 (a screen) fewer than the worst terminal of `v329+hourly`;
- `a+b`: no missing line at all, at least 4,900 unbroken lines in every terminal, and not shorter than with the hourly.

v1.4.329 itself drops output above 2 MiB before either build starts, so older lines are missing in both of its cells. That is reported and compared, not counted as a loss of this PR.

PASS if all of it holds in all nine sessions, otherwise FAIL; NO ANSWER if a session doesn't count. Times are reported, not judged. A session that stops for a reason outside Orca is repeated once.
`node signed-judge.mjs <dir>`.

## Kept output on macOS, signed builds, second setup (2027-01-01)

A setup change after a run without an answer: in run 53144861080 launchd's service took over in 0 of 9 sessions, main included, because the app's preparation of it ran into its 20 s limit. On real Apple silicon Macs that is
rare (telemetry: under 0.1% of first starts after an update), so the lab is suspected. Builds, cells, counts and every rule of the section above stay. No product code changes. Only this differs:

- Every terminal has written its 3.2 MB, the new app is in place, and then the 1-minute load must be below 1.5 before it opens; after 3 minutes it opens anyway. The load and the wait are recorded.
- The terminals still write 20 lines a second, which the count of kept lines needs, but no longer rename a file for each line.
- No blocked hosts. The app's own setting "notify" stops its updates; a session with a downloaded update doesn't count. The policy files have revision 1000, so the live policy can't move the service to Bun.
- 10 terminals instead of 20 if the trial shows that 20 keep the Mac busy.
- Recorded from outside the app, for the first start and the one after the update: copy, signature reads and verify (process list, 4 times a second), load, processor time by program, and the system's log of its
  signature services.

First one uncounted `a+b` session. It uses 20 terminals; if the load is still 1.5 or more after 3 minutes, that session ends before the new app opens and one with 10 follows. If launchd doesn't take over there, stop and report the
step times. Only otherwise the nine counted sessions run, with the trial's number of terminals in all of them.

Trial, run 53149202768, not counted. 20 terminals: load still 4.0 after 3 minutes, so it ended as planned before the new app opened. 10 terminals: load 2.3 after 3 minutes, launchd's service took over, verify 3.0 s, copy and
signature reads under 0.25 s each. So the nine counted sessions run with 10 terminals, and the new app opens after the 3 minutes even if the load is above 1.5. One change that only records: the watch of the first start now lasts
until the terminals are open, because the service starts later than it ended.

## Release check: v1.4.329 to the first hourly with #94242 (2027-01-01)

#94242 is merged as 90c5efa652b3. The first published hourly that contains it is v1.4.330-hourly.202701011601, commit 612bafd56bb7; the job reads the commit from the release and stops if it is another. Linux x64 and Windows x64, packages as published.

`v329+hourly`, 12 sessions per system, with the rule and setup of "Release check: v1.4.329 to main 508d2810a541": output that fits, 20 terminals, 20 lines a second before, during and after the update.

- PASS, per system: all 12 sessions finished with 0 dead shells, 0 terminals under 4,900 unbroken lines up to their last one, and 0 missing, repeated, misplaced or foreign lines.
- FAIL: anything else in a finished session. Then v1.4.329 to v1.4.329 runs in the same lab before the hourly is blamed.
- A session that stops for a reason outside Orca is repeated once; until then that system is UNDECIDED.

`hourly+v329`, 3 sessions per system, is the downgrade. Reported in full; only a dead shell or a service that doesn't start blocks.

Two differences from the earlier check: published packages instead of a lab build, and updates on the app's own setting "notify", so that the hourly doesn't download a newer one during a session.
`node release-judge.mjs --hourly <dirs>`, `node release-judge.mjs --downgrade <dirs>`.

## Release check once more: v1.4.329 to hourly 299874a27f15 (2027-01-01)

Run 53166502312 passed on 612bafd56bb7. Two refactors in daemon and terminal code came after it (a90b842ac6c2, 416d2d8f2611), so the check is repeated on v1.4.330-hourly.202701011801, commit 299874a27f15, which contains both. Cells, counts, setup, rule and
judge are exactly those of "Release check: v1.4.329 to the first hourly with #94242"; only the build differs. Only this run's sessions count (87xxx Linux, 88xxx Windows).

## Release check, third build: v1.4.329 to hourly 3522ad50ca37 (2027-01-01)

v1.4.330-hourly.202701012101, commit 3522ad50ca37, which contains 299874a27f15. Cells, counts, setup, rule and judge are exactly those of run 53181526600; only the build differs. Only this run's sessions count (89xxx Linux, 90xxx Windows).

## Release check, the release itself: v1.4.329 to v1.4.330 (2027-01-02)

v1.4.330 as published in stablyai/orca, tag commit 7ab6a84d2861, which contains 3522ad50ca37 and 433 later commits. The job reads the commit from the tag. "hourly" in a session name means this release. Cells, counts, setup, rule and judge are exactly those of run 53181526600; only the build differs. Only this run's sessions count (91xxx Linux, 92xxx Windows).
