# Rule for the hung Linux server checks

Written after pilot run 53232824037, which is not counted, and before the first counted run. Any later change is added at the end with its reason; nothing above is edited.

## Subject

- Published files of v1.4.329 (`orca-server-bun-linux-{x64,arm64}.tar.zst` and the Node server beside it), checked against their published sums. The newest hourly release carries no Linux server files.
- `findHungUnpublishedServer` from this branch's base, called over the product's SSH connection to a real sshd, 180 s minimum age, telemetry off.
- Limits under test: CPU 100 ticks, `wchar` 512 bytes, `write_bytes` 0, server `wchar` in at most 3 looks, 24 looks of 5 s.

## What counts

A check counts only if it ran over ssh2, gave HUNG or OTHER, and the account itself could read `/proc/<pid>/io` of every live process of the server before and after. Otherwise it is INVALID: neither pass nor fail. An ended child (zombie) whose counters cannot be read is the product's problem, not the script's, so such a check counts.

- Hang: unpublished and alive before and after. `main-late`, `publish` and `publish-main` also need a connected terminal daemon before and after.
- Slow start: alive and unpublished for the whole check, and the same process must publish its port after the slowness is taken away. That proves it was working.
- A slow start that was kept needs a reason in the raw numbers (CPU, writes, looks, thread in D or R). Without one it is INVALID.

## Pass

| Cases                                                                                                                                                        | Must be                                           | At least                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------- | ------------------------------------------------- |
| Hangs: main-early, main-late, loop-early, loop-mid, publish, publish-main                                                                                    | HUNG with the right PID, every time               | 5 servers per kind and chip, 2 checks each        |
| loop-mid on ext4, ext4 without journal, xfs, btrfs, tmpfs, overlay, NFS                                                                                      | HUNG, every time                                  | 3 servers per file system and chip, 2 checks each |
| Slow: disk-read, disk-upgrade, nfs-read, nfs-upgrade, nfs-outage, nfs-small, sshfs-read, sshfs-upgrade, sshfs-outage, sshfs-small, tmpfs-starved, lock-lease | OTHER, every time                                 | 5 servers per kind and chip                       |
| Healthy, published                                                                                                                                           | OTHER; the full move leaves it alone              | 3 servers per chip                                |
| Full move with a hung server                                                                                                                                 | server stopped, record names the Node server      | 3 per chip                                        |
| Counters hidden                                                                                                                                              | OTHER, reported as CANNOT-ANSWER, never as a pass | 3 per chip                                        |

One counted FAIL fails its row. A row with too few counted checks is "not shown". Checks on one server are not independent, so n is given in servers.

## Each limit

- A limit **holds** if no counted hang was kept because of it and no counted working start stayed below all limits.
- It has **margin** if the largest hang is at most half the limit.
- A better limit must separate all counted hangs from all counted working starts by a factor of at least 2 on the signal it uses, on both chips. One that only fits the late hang is not proposed.
- For that choice, each look is stored per process: bytes, calls, CPU, reads, and where its threads wait.

## Verdict

The switches may be raised on this evidence only if every row passes. A missed hang and a working start taken as hung are both product results. The second is the worse one, because it stops a working server.

## Not decided here

- `healthy-nofile` (a healthy server whose port file was lost) and `bounded-*` (waits the product ends by itself) are reported, not judged.
- `trace-*` runs under strace and is never counted.

## How each state is made, always outside the product

| Kind                  | Stand-in                                                                                             |
| --------------------- | ---------------------------------------------------------------------------------------------------- |
| main-early, main-late | a file that the main thread reads is a pipe nobody writes to, before / after the daemon is connected |
| loop-early, loop-mid  | the same for a file read in the background                                                           |
| publish               | standard output is a full pipe nobody reads, so the port is never published; all late timers run     |
| publish-main          | as publish, then a debugger parks the main thread in `pause()` and detaches                          |
| disk-*                | ext4 on dm-delay; 200 MB profile, or its upgrade from the old single file                            |
| nfs-_, sshfs-_        | real NFSv4 or sshfs through a relay with delay, byte rate or a full stop (outage)                    |
| *-small               | new profile over a 1.5 s delay, kept in memory on the far side                                       |
| tmpfs-starved         | data in tmpfs, 0.1% of one core once the server holds its lock                                       |
| lock-lease            | another process holds a file lease on the profile index                                              |

## Changes after results were seen

Added after run 53234208473 (hang, fs and healthy counted there; its slow parts were pilots) and a local try-out of the sshfs cases, before the first counted slow run. Nothing above is edited.

1. **sshfs: only the `profiles` folder is on sshfs, the rest of the data folder is local.** With the whole data folder on sshfs the server quits with EPERM when it makes its socket, so it can never prove it was working. Those pilot checks are INVALID. In the local try-out the new arrangement published for read, outage and upgrade; small was not finished.
2. **New kind `sshfs-small4`: as sshfs-small, with a 4 s delay instead of 1.5 s.** Chosen after seeing that 1.5 s was kept in the pilot and that 4 s was taken as hung locally. Judged by the same rule, but reported separately as a case picked for being hard. `sshfs-small` stays at 1.5 s.
3. lock-lease was taken as HUNG in both pilots. It stays in the table unchanged and its row is expected to fail.

# Second rule: the changed check and the server that gives up

Written before any CI run of the changed code. Two local try-outs came first: they showed that one kernel names a futex wait `__futex_wait`, now on the list, and that `loop-rpc` is missed by both checks. Runs 53232824037, 53234208473 and 53239693094 are the data the change was designed on; nothing from them counts here. Everything in the first rule stays, except what this part replaces.

## Subject

- **Changed check**: the product file on this branch. **Old check**: `check-before.ts`, its text before the change. Both run at the same moment on the same server. The old answer is reported, never judged.
- **published**: the v1.4.329 files, as an installed server. **patched**: the source of v1.4.329 plus `self-exit.patch`, built in this run the way the release is built. Its Node partner is the published one.
- New limits: CPU 100 ticks, `wchar` 1024 bytes, `write_bytes` 32768, server `wchar` in at most 8 looks, and every thread of every live process must sleep at a place on the list of idle waits. An unknown name, "0" or an unreadable counter means OTHER. Only processes in state Z are skipped.
- The server gives up when publishing takes 60 turns of a 1 s timer.

## Pass

| Cases                                                                                                                                                                                                                                                                                                                                            | Server    | Must be                                                                                                                                                                        | At least                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| main-early, main-late, loop-early, loop-mid, publish-main                                                                                                                                                                                                                                                                                        | both      | HUNG with the right PID, every time                                                                                                                                            | 5 servers per kind, chip and server, 2 checks each |
| loop-rpc                                                                                                                                                                                                                                                                                                                                         | patched   | HUNG with the right PID, every time                                                                                                                                            | 5 servers per chip, 2 checks each                  |
| loop-mid on the 7 file systems                                                                                                                                                                                                                                                                                                                   | published | HUNG, every time                                                                                                                                                               | 3 servers each per chip                            |
| healthy, healthy-nofile                                                                                                                                                                                                                                                                                                                          | both      | OTHER, every time; the full move leaves healthy alone                                                                                                                          | 3 servers per chip and server                      |
| leave-hung                                                                                                                                                                                                                                                                                                                                       | both      | server stopped, record names the Node server                                                                                                                                   | 3 per chip and server                              |
| unreadable                                                                                                                                                                                                                                                                                                                                       | both      | CANNOT-ANSWER                                                                                                                                                                  | 3 per chip and server                              |
| the 12 slow kinds and sshfs-small4                                                                                                                                                                                                                                                                                                               | patched   | OTHER, every time, and the same process publishes after the slowness is lifted                                                                                                 | 5 servers per kind and chip                        |
| giveup                                                                                                                                                                                                                                                                                                                                           | patched   | the server ends by itself 55 to 95 s after its start and logs why, exactly twice, and each run holds the lock; then everything under _Moved_ within 300 s of the first connect | 5 servers per chip                                 |
| recover-main (full output pipe and main thread stuck, so it cannot end itself), recover-loop (start file that never opens)                                                                                                                                                                                                                       | both      | the check finds the one Bun server and it is stopped; then everything under _Moved_ within 480 s of the first connect                                                          | 5 servers per kind, chip and server                |
| keep-stop, keep-freeze (90 s inside the publish step), keep-starve (1 ms of CPU per second, shared with 30 endless loops, from the publish step on), keep-busy (32 endless loops per core beside a server of the lowest class, from the publish step on), keep-nfs (its folder on a network share that is gone for 90 s inside the publish step) | patched   | the same process publishes, is alive 75 s later and answers at its port                                                                                                        | 5 servers per kind and chip                        |
| keep-healthy: published, then 90 s each of stop, freeze and 0.1% of a core                                                                                                                                                                                                                                                                       | patched   | alive and answering after each                                                                                                                                                 | 5 servers per chip                                 |

`loop-rpc` is new: a background read that never ends while the server opens its port, after the daemon is connected and before the late timers. On the published server it is expected to stay missed, because a 4 s poll for `orca-environments.json` already runs there; it is reported there, not judged. `self-exit.patch` also lets that poll start only after the port is published, so on the patched server it must be found.
`publish` on the published server is expected to stay missed by the check; it is reported. On a patched server `giveup` takes its place.

The kinds of hang are closed with this list. A hang that is missed is a known limit and is named. A working server that is stopped, or that ends itself, fails the whole rule, in any case and on either chip.

A real suspended machine cannot be had on these runners. keep-freeze stops all tasks the way a suspend does, but the clocks run on.

## Margin on fresh data

- Largest hang at most half of each limit: CPU 50, `wchar` 512, `write_bytes` 16384, looks 4; and no hang with a wait outside the list in any sample.
- Each server that must be kept shows, in the 120 s after its check began, at least twice what it needs: a busy thread or a wait outside the list in at least 2 looks, or a number at twice its limit (16 looks for `looks`).

## Reported, not judged

`hardened` and the `waits` job: what an ordinary account can read with `kptr_restrict=2`, `ptrace_scope=3` and `hidepid=2`. `bounded-*`, `trace-*` and every part named pilot*.

## Added after the pilot 53249084043, before any counted run of the changed code

Seen there: on all 4 `giveup` servers the Node server was refused (`U:BAD_META:LOCK`), because the lock a failed run leaves must first be 30 s old, and the script asked five times without a pause. The product and its limits are unchanged by this.

**Moved** means all of these, with no click and no new connect:

- The Node server of the pair answers at its published port, and the record names it. The time runs from the first connect to that first answer. Limits: 300 s when the server ends itself (two runs of 60 s, the 30 s lock age and the desktop's pauses up to 30 s), 480 s when it must be found (180 s start wait, 120 s check, stop, then the same).
- The terminal daemon keeps its PID, the Node server reports that same daemon, and the terminal never pauses for more than 3 s.
- The Node server reports the last Bun run as ended without stopping.
- The desktop's status never becomes `blocked`, and no card says that the server is down for good.

The retries are the product's own: `RuntimeHostStatusOwner` (3, 6, 12, 30, then every 60 s) around `ensureManagedOrcadServing`, over real SSH. The tunnel, the pairing and the window are not part of it.

**keep-starve and keep-busy** published after 2.5 s in the pilot, because the step needs under 10 ms of CPU. They now start with the step and press harder. A server counts only if the step then lasts at least 60 s; a shorter one is INVALID. With fewer than 5 that count per chip, the case is listed as untested.

**The `unix` wait** in the `waits` job was wrong (its other end was closed at once). Fixed; if it stays unread, the wait is listed as unmeasured. The name must then match the list or the server is left alone.

## Changed after seeing results (run 53250858126, not counted)

On all 4 servers of that run the Node server came up 35 to 39 s after the second failure, and the terminal daemon had a new PID. The rule demanded the old PID. A planned live handover moves the terminals to a daemon of the new build, so the PID says nothing about them. The line "the terminal daemon keeps its PID, the Node server reports that same daemon, and the terminal never pauses for more than 3 s" is replaced by **the terminals survive**. The old line is still reported beside it (`OLD RULE same daemon pid`).

Four terminals are open during the whole case: one prints a numbered line every 0.02 s, one every 0.2 s, one runs a full-screen program that redraws and reads keys, one is an idle shell with 200 lines in its scrollback. They survive only if all of this holds:

- The same 4 shells and the same 3 programs in front of them: same PID, same start time.
- No numbered line lost or doubled. The lines the daemon holds right after the server answered must reach back before the daemon changed, or the case shows nothing and fails.
- The 200 old lines are still in the scrollback, once each and in order.
- The full-screen program is still on its own screen, goes on drawing, and gets a key typed afterwards.
- Typed input reaches the other three shells afterwards.
- No program was held up for more than 3 s, and all still print 60 s later.
- All 4 are held by the daemon the new server reports, and that is the only daemon left.
- If the daemon changed, the new server's log says that the live handover moved 4 sessions and none failed.

`control-plain` and `control-update`: the same terminals through a start with no failure before it, from the published Bun server to its Node server and to another Bun build. They show what an ordinary move or update does today. At least 3 per chip, same demands.

The median time from first connect to a working server is reported. The time spent waiting for the lock to be 30 s old is a known cost.

### Script fault in pilot 53252297070 (not counted)

All 16 handover cases were marked FAIL by one term only, "never `blocked`". The script closed the status owner after the first good answer; the owner's own `dispose` then publishes `blocked` with `retired`, and the script had recorded that too. `trace-status.ts` shows it: an ordinary move from the published Bun to the published Node server stays `verified` until the script closes the owner, and a wrong token is seen as `blocked` with a reason.

The term stays and is now stricter: the status request is the product's own, signed in with the pairing kept from the first server; the status must end `verified` and never be `blocked`, both for 9 s after the first good answer and again 60 s later. What closing the owner publishes is recorded apart.

This fix was made after seeing those results. Checked against the kept data of that pilot before the counted run: with the history saved before closing, all 16 cases pass; with a `blocked` put in before the first good answer, after it but before closing, or 60 s later, all 16 fail. The new signed-in request itself was tried only on one machine (`trace-status.ts`) before the counted run.

## The counted run

The run of the commit that adds this line, every part named `counted`, on fresh servers on both chips. `keep-busy` stays in it and is listed as untested if it stays under 60 s.

### Script fault in run 53254612494: its handover cases are not counted

Written after seeing six of its cases (`control`, arm64): all six moved, kept their terminals, and were refused the signed-in request (`unauthorized`), at once and 60 s later. The script took the pairing from the first server's ready line and never signed in with it before the move. A server that starts drops an offer nobody has used and makes a new one (`withoutStaleUnreusableUnboundOffers`); a desktop signs in when it pairs. Tried with the published servers on one machine, twice each: never used, refused; used once before the move, accepted by the next server.

- The script now signs in to the first server before the move. If that fails, the case is INVALID, never PASS. Nothing else in the rule changes: a refusal after that sign-in is a FAIL.
- Every verdict on a handover case (`exit`, `control`, `recover`) of that run is void because of this script fault, PASS and FAIL alike. The rerun, on its own branch and on fresh servers with the same numbers, replaces them as a whole, never case by case. Their other terms are still read: a lost terminal or a stopped working server there still counts against the change.
- Its other groups send no signed-in request and stay counted.

## keep-starve on arm64, again in full

Written after seeing run 53254612494 and before this rerun starts. There, arm64 had 4 servers that count: the publish step of the fifth lasted only 44.1 s. All five published and stayed alive. Under the rule the case is untested.

- 8 new servers, planned before the start: 4 jobs on fresh runners, 2 servers each, one after the other. Here `keep-starve` runs alone; in the first run four other `keep` servers ran beside it on the same machine.
- At least 5 of the 8 must count, which means a step of at least 60 s. With fewer, the case stays untested.
- Every server is judged, counted or not: one that is stopped, ends itself or is wrongly called hung fails the case.
- The first five stay in the report beside these. They are neither added to the 8 nor replaced.
- No limit changes. `keep-busy` is not run again: untested, its step lasted 8.6 to 25.2 s.

## Result of the hang rows in run 53254612494

Written after seeing the results.

hang: FAILED on arm64 (3 of 152 single checks missed; x64 152/152). Code kept, because a false stop is worse than a late recovery. Switch stays blocked until the forced-miss run passes.

- The misses: `fs-btrfs-3` check 1 and `hang-loop-early-5` (published) check 2, where the recorder saw a thread in state R; `hang-publish-main-5` (patched) check 2, where the same cause is inferred, not recorded.
- Each of the three servers was found by its other check. A recovery after a miss in a full handover has not been seen.

# The desktop's own retry

Written during pilots 53272777875, 53274726000, 53277524920, 53280341553, 53284214268 and 53286257266, which are not counted, and before the counted runs. Judged by `judge_retry.py` from the raw files.

## Subject

- Product: the three `fix(ssh)` commits up to `af1167e86df7`, on main `253157407669`, which has pull request 103260. The check itself is unchanged.
- Servers: the Bun and Node server of that same main, full builds of run 53284214268, on fresh x64 and arm64 machines. So the server's own exit after 60 s and the sweep gate are the merged ones.
- Desktop: `desktop.ts`, the product's own SSH connection, tunnel, environment store, status owner and control connection with one open stream. No window, and no browser connection.

## Forced miss

A thread loaded into the real server sleeps like its idle threads. At the second look of a check it really runs for 0.75 s. Product and check are not touched. A forced miss counts only with this proof from the raw files: the check said OTHER, it ended inside that run, the recorder saw that thread in state R and no other thread in R or D, and the server used under 100 ticks of CPU. Without the proof the case is INVALID.

## Time limit, from the code's schedule

Counted from the start of the server that hangs until the desktop is verified and connected.

- 180 s minimum age, up to 60 s to the next retry, 125 s check, up to 25 s to stop, 35 s for the lock, the rest for proofs and the Node start: **480 s**.
- **75 s more for each miss**: one look, the wait of up to 60 s and its overhead. So 555 s and 630 s.
- A second desktop gets 60 s more for its own redial.
- A miss that nobody forced also adds 75 s. It is listed as such.
- A server that gives up by itself: 65 s to its own exit, 15 s to shut down, up to 60 s to the next retry, 35 s for the lock, the rest for the Node start: **240 s**, and 300 s with two desktops.

## Rows, per chip

| Row                                                     | What happens                                                                               | Cases                                              |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| `before_<hang>_0`                                       | Connected before, server stopped, one Connect starts a server that hangs, then nobody asks | 5 each of `main-early`, `publish-main`, `loop-mid` |
| `before_<hang>_1`                                       | The same with the first check missed                                                       | 5 each                                             |
| `new_<hang>_1`                                          | The desktop was never connected, first check missed                                        | 5 each                                             |
| `before_loop-mid_2`, `new_loop-mid_2`                   | Two misses in a row                                                                        | 5 each                                             |
| `two_<hang>`                                            | Two desktops, both connected before                                                        | 2 each                                             |
| `stopped_hand`, `stopped_button`, `stopped_hung-killed` | Server ended by signal, by the product's own stop, or killed during the check              | 3 each                                             |
| `lost`                                                  | Healthy server whose port refuses this desktop for 8 minutes                               | 5                                                  |
| `slow_lease`, `slow_starved`                            | A start that works but is held up for at least 305 s: the minimum age and one whole check  | 3 each                                             |
| `gap`                                                   | A click on Stop 5 s after the recovery began its 35 s wait for the lock                    | 3                                                  |

In a second run of their own, per chip:

| Row                | What happens                                                                                    | Cases |
| ------------------ | ----------------------------------------------------------------------------------------------- | ----- |
| `before_gaveup_0`  | As above, but the server cannot publish its port and ends itself after 60 s                     | 5     |
| `two_gaveup`       | The same with two desktops                                                                      | 2     |
| `stopped_old-line` | A server killed by signal, its lock left behind, the log holding a give-up line of an older run | 3     |

## Pass

- Recovery rows: every desktop is back within the limit with nobody asking, and its signed-in request is answered. The check named the hung server and nothing was stopped before that. One desktop made the stop. One Node server is left, at most one Node start was repeated, and no two servers ever ran at once. The terminals survive, by the same list as above. Status never `blocked`. One SSH connection per desktop for the whole case.
- Stopped rows: no start for 10 minutes, while at least 8 retries of the new path ran.
- `lost`: the same process all the time, connected again once the port is open, at least 6 retries ran.
- `gap`: the host is as the answer says. Refused: one Node server runs and a second Stop ends it. Done: nothing runs, nothing is active and nothing starts in the 150 s after. Never more than one comeback.
- Give-up rows: as recovery rows, but without the two terms on finding and stopping. Instead the server ended itself 55 to 95 s after its start, no desktop sent a kill and no check said HUNG.
- Slow rows: the same process publishes after the slowness is lifted and the desktop connects. No check called it hung.

One FAIL fails the change. INVALID is neither; a row with fewer valid cases than planned is run again in full on fresh servers and both results are reported. A lost terminal, a stopped working server, a start of a stopped server or two servers at once counts as FAIL even in a case that is otherwise INVALID.

## Known limits, not tested as recoveries

- If SSH drops or the app quits between the stop and the Node start, or both Node starts fail, the server stays stopped until somebody connects.
- A host reached only through the system's `ssh` program is not covered.

## What the pilots changed

- **Product fault, fixed.** A server that hangs in its event loop keeps its lock fresh. The host then refused the Node start, and the new path did not wait and try again, so the server stayed stopped (4 of 4 `loop-mid` cases in 53277524920). It now waits out the lock there too. This run tests the fixed code.
- **Script fault, fixed.** In one arm64 case of 53280341553 the check said HUNG and the desktop did nothing; it recovered on the next try after 578 s, over the limit. The script's own listener on the SSH channel can swallow the start of an answer. Tried apart with a busy event loop: lost 436 of 2000 answers with that listener, 0 of 2000 without it, 0 of 2000 with the new one. That this happened in that case is inferred, its raw answer was not kept. If a check says HUNG again and nothing follows, it is a FAIL.
- The Connect step first ran only one of its two parts, so no server started. Script fault, fixed.
- `slow_starved` ended after 325 to 347 s by itself, so the slow rows ask for 305 s instead of 7 minutes.

- The first two gap cases (53284214268) clicked after a `loop-mid` hang, when the Node server had already started, and the script lacked a part that Stop needs. Script faults, fixed; the row now uses a server that gave up, where the wait always happens. In 53286257266 Stop was refused in all 4 cases, the server came back once and the second Stop ended it.
- After a `loop-mid` hang the 35 s wait happens only sometimes: the server renews its lock every 60 s and is killed about 360 s after its start, so half a second decides. Both are a pass. The time from the stop to the Node start is listed for each case.

## The counted runs

- **Changed before any result was seen:** counted run 53283246780 was cancelled after about 5 minutes, its results unread, because the servers had to come from merged main instead of v1.4.329 with the patch. It is replaced by the first run below and counts for nothing.
- First: the run of the commit that adds this line, all 8 parts, 84 cases per chip.
- Second, after the first has ended: the give-up rows. **Changed before it started:** they now run on the final code, see the next part.

Nothing is left out or repeated by choice.

## Result of the first counted run, 53287947156

165 of 168 cases pass, no FAIL, 100 of 100 forced misses with their proof, 1 miss nobody made (arm64, `before_loop-mid_2-5`, its cause not seen by the recorder). `slow_starved` on x64 is INVALID 3 of 3: these servers published after 267 to 288 s, less than the 305 s asked for. They were never called hung and the same process served on. The row is run again in full on both chips, in the run of the final code. **Changed script:** a second process now shares the starved server's 0.1% of a core.

# The final code

Written after run 53287947156 was started and before any of its results was read, and before the first run of the rows below.

## Subject

- Product: the branch up to `e7f8f85a2b32`. New since the part above: hosts reached through the system's ssh stay on Node, and the retry slows to one try every 5 minutes after 14 tries, about 10 minutes. It returns to 60 s when the record or the process on the host changes, and to the start of the schedule on Connect.
- Servers: both, for two app versions, built from the commit that is run. The second version is the same code with the next version number.

## Time limits

- Within the first 10 minutes as above: 480 s, 75 s more per miss, 240 s and 300 s for a server that gives up.
- A start after the 10 minutes that this desktop did not ask for: up to 300 s to the next try takes the place of the minimum age and the 60 s. 300 + 125 + 25 + 35 and the same rest make **540 s**, 75 s more for a miss nobody made.

## Rows, per chip

| Row                                           | What happens                                                                                                            | Cases  |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------ |
| `before_<hang>_1`                             | As above, first check missed, all within the first 10 minutes                                                           | 2 each |
| `before_gaveup_0`                             | The server cannot publish its port and ends itself after 60 s                                                           | 5      |
| `two_gaveup`                                  | The same with two desktops                                                                                              | 2      |
| `stopped_old-line`                            | A server killed by signal, its lock left behind, the log holding a give-up line of an older run                         | 3      |
| `slow_starved`                                | As above, with the changed script                                                                                       | 3      |
| `reused`                                      | As `before_gaveup_0`, and the dead server's process number goes to an unrelated process of the same user                | 3      |
| `late_after`                                  | Stopped for over 10 minutes; another desktop starts a server that hangs 5 s after a try at the slow pace, and is closed | 1      |
| `late_before`                                 | The same, 200 s after such a try, so the next one sees a server too young to judge                                      | 1      |
| `moved`                                       | Stopped for over 10 minutes, then the record names another version, and nothing is started                              | 1      |
| `pace`                                        | Stopped for 21 minutes, then one click on Connect starts a server that hangs                                            | 1      |
| `switch_builtin-first`, `switch_system-first` | Two desktops, built-in and system ssh, on one host, through two app versions; the steps are in `steps.py`               | 2 each |

## Pass

- Recovery and give-up rows: as above. `reused`: the other process runs on, and the recovery is not held up by it.
- `slow_starved`: as above.
- `late_*`: no start while stopped, then as a recovery row within 540 s. `late_before`: the first try after the start comes before the server is 180 s old, and the next one within 75 s of it.
- `moved`: no start in the 540 s after the change, and after the first try that sees it the next two follow within 75 s each.
- `pace`: no start in the 21 minutes, 1 to 4 tries in the last 11 of them, and after the click as a recovery row within 480 s.
- `switch_*`: after every step the record and the one running server are the one `steps.py` names. A server starts once in a step that changes it and never otherwise. The desktop with the system's ssh reports `system_ssh` exactly in the steps where it connects to this version's Node server; the other one never does. Every event fits its schema.

Both orders hold three moves: Node to Bun, the app update to Node, and Node to Bun again. Any further move is a FAIL. FAIL, INVALID and repeats as above.

Known and not a row: a click on Update by a desktop that has no Bun server of its own moves a host from Bun to this version's Node server, and the next connect of the other desktop moves it back. The app does not offer that update.

## After pilot 53294396215 (not counted), before any counted run of this part

Script faults, mended; no limit and no demand was changed:

- The web server for the Bun download spoke HTTP/1.0 and closed the connection early, which ended the desktop's process. It now speaks HTTP/1.1.
- `switch.ts` cut the outcome of an update at 600 characters and then parsed it.
- `retry.py` read the log of a Node server that was never started, so a case that did not recover ended as a script fault and not as FAIL.

Product findings, the same on both chips. These cases are FAIL by this rule, not INVALID:

- `late_after`, `late_before`: the check found the hung server in time, but the desktop that had started it was closed, and the fence it left blocked every try. The server stayed hung.
- `reused`: the other process was left alone, but the dead server's lock was taken for a live owner, because only the process number was compared and not its start time. There was no recovery.

## Both decided and mended; added before the next pilot and before any counted run

Product, new since that pilot:

- A desktop clears another one's start lock before it judges the server, only if the lock's holder is proven gone and no update journal is there. Age alone never clears it on this path.
- A process number counts as reused only if all of this holds: same machine, boot, process and time namespace; the recorded start time differs from the process's; that process started after the lock's last refresh; the lock is over 5 minutes old; the clock has not been set since the lock was written. Any doubt reads as a living owner. The runtime file with the same number follows the same rule.

Changed limit: `reused` 240 s -> **480 s**. The lock has to be 5 minutes old first: 60 for the server to end, 300, 60 to the next try, 25 for the start, 35 for the rest.

| Row, per chip             | What happens                                                                                                                                                                                 | Cases  |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| `fence_slow`              | The desktop that started the hung server lives, on a line that delays every byte by 1 s each way                                                                                             | 2      |
| `fence_paused`            | That desktop is paused (SIGSTOP) for 1300 s, past the 20 minutes after which other paths take a lock by age, then goes on                                                                    | 1      |
| `fence_journal`           | That desktop is gone and an update's journal lies beside its lock; watched for 480 s                                                                                                         | 2      |
| `owner_bun`, `owner_node` | A real server of that kind: living, paused 330 s, with a wrong start time, with each of six fields missing, null or odd, asked from another time namespace, then dead with its number reused | 2 each |

Who owns the profile (`owner_*`), 45 questions per case, each put to both copies of the check, the one inside the Bun server and the script on Node:

- PASS: a living or paused server is never CLEAR, whatever its lock says. The reused number is LIVE while the lock is fresh and CLEAR once it is over 5 minutes old. With any field damaged, or asked from another time namespace, it is not CLEAR. The paused server goes on and answers, and after the reuse one start brings up exactly one server and leaves the other process alone.
- One CLEAR where it must not be is a FAIL of the whole change, on either chip.

`fence_slow`, `fence_paused`: the lock's holder is seen alive all the time, another desktop asked for the lock, and it was not taken over; the hung server runs on until the lock is free; then back within 540 s, terminals survive. `fence_journal`: lock, journal, record and server unchanged for 480 s. That host stays down until someone acts, a known limit.

`late_*` besides: the lock was taken over from the closed desktop.

Known limit: a number reused by a process of another user reads as a living owner, because its namespace cannot be read.

## After pilot 53301092181 (not counted), written after seeing its results and before the next run

No product code changed. The repeat uses the servers built by that run.

Results, both chips alike: `late_after`, `late_before`, `fence_slow`, `fence_journal` and both `switch_*` PASS. `reused` and `fence_paused` FAIL. `owner_bun` on both chips and `owner_node` on x64 FAIL; `owner_node` on arm64 INVALID.

- `owner_*`: no wrong CLEAR, but no CLEAR at all. The script took the number 0.6 to 0.7 s after the lock's last refresh. The product lets go only if the other process started over 1.5 s after it, so that stays LIVE for good. This is a known limit and is not changed.
- `reused`: most likely the same. The server ends itself at 60 s, when its first refresh is due, and the number was taken at once. The lock's time was not recorded. The Bun server that appeared at 602 s was started by this script's own request after the time limit, not by the retry.
- `owner_node`, arm64: another process had the number for a moment and the script gave up. Script fault.
- `fence_paused`: the lock's holder ended about 500 s into the pause, and the lock was taken about 110 s after that. Why the holder ended is not known. Not part of the repeat.

Script changes:

- The number is taken once 3 s have passed since the lock's last refresh, and the gap is recorded. If another process has it, the script waits for it, up to 120 s. Under 3 s the case is INVALID.
- `owner_*` has 47 questions, two more, both with LIVE expected: the number taken at once after the end, and a lock refreshed 1 s before the number was taken, past the 5 minutes (the lock's file time is set for this one).
- `reused`: INVALID if the desktop acted before the number was taken. FAIL if it let go before the lock was 5 minutes old.
- The job ends red unless every planned case is there and is PASS. Before, it was green whatever the judge said.

Changed limit: `reused` 480 s -> **485 s**. 61 for the server to end and its last refresh, 300 for the lock's age, 62 to the next try and through it (the pace is 60 s by then), 2 for its first steps, 25 for the start, 35 for the rest.

The repeat, not counted: `reused`, `owner_bun` and `owner_node`, two cases each per chip.

## A desktop that falls asleep with the lock; added before the next pilot

`fence_paused` is replaced: it did not say whether the connection stayed open. Three ssh servers now run, each with its own log: port 2222 as the machine is set up, 2223 never drops a silent client, 2224 drops one after about a minute. What a log says about the case's account is written down with the time.

| Row, per chip          | What happens                                                                                                                                          | Pilot |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| `fence_open`           | The desktop that started the hung server is paused for 1560 s on a connection that stays open: 20 minutes and one more try at the slow pace           | 1     |
| `fence_aged`           | The same for 480 s, with the lock's folder time set 25 minutes back at the start                                                                      | 1     |
| `sleep_<point>_drop`   | The desktop stops itself at that point, the host closes the connection, another desktop takes the lock and brings the host up, then the first goes on | 1     |
| `sleep_<point>_holder` | The same, but only the lock's holder on the host is killed, so the connection still works and the next command reaches the host                       | 1     |

Points: `lock`, right after it has the lock; `launch`, when it is about to send the command that starts the server; `wait`, the server started and hung, when it is about to wait for the port. At `lock` and `launch` no server runs, which the retry leaves alone by design, so the other desktop clicks Connect. At `wait` its retry acts by itself. `sleep_wait_drop` uses port 2222, to see what this machine's own settings do.

- `fence_open`, `fence_aged`: as `fence_paused` before. INVALID if the ssh log shows the connection ending, or if nobody asked for the lock once it was 20 minutes old.
- `sleep_*` PASS: after it goes on, for 120 s, the first desktop starts no server and stops none, no file of the lock, the journal, the records, the slots' process and port files or the server's lock changes, the same one server runs, never two at once, the terminals survive. In `_holder` rows the command it was about to send must be refused on the host by the lock's check.
- `sleep_*` INVALID: not stopped at that point with the lock held, the lock never changed hands, the other desktop not served, or the ssh log does not fit: a closed connection in `_drop`, none in `_holder`.
- The terminals are looked at as soon as the host is back.

`reused`, `owner_*` run once more, now with the new process's start time in the record. The gap stays 3 s and not 5: in `reused` the desktop's first try comes 3 s after the server ends and checks the number about a second later.

## After the first `sleep_*` cases of pilot 53307408715 (not counted)

- `sleep_launch_*` and `sleep_wait_*`: INVALID on both chips, script fault. The command that starts the server is long and goes over stdin, so the script never saw it and never stopped there. It now looks at what is sent over stdin too, and at `launch` it stops after the channel is open and before the text is sent.
- No limit and no demand changed. All six `sleep_*` rows run again, two cases each per chip, on the same servers.
- The earlier unknown is known: this machine's ssh server has `ClientAliveInterval 120` and `ClientAliveCountMax 3`, so it drops a silent client after about 480 s. That fits the holder's end at 499 s in `fence_paused`; `sleep_wait_drop` shows it in the log.

## After pilots 53307408715 and 53311163751 (not counted), written after seeing them

- `fence_open`, `fence_aged`, `reused`, `owner_*`, `sleep_lock_drop`, `sleep_lock_holder`, `sleep_launch_holder`, `sleep_wait_drop`: PASS in every case, both chips.
- `sleep_launch_drop`: reported FAIL in all four cases, by a judge stricter than this rule. The command went into a connection that the host had already closed; its channel ended without one byte of an answer, and the judge took that end for an answer. No server was started and no file changed. A start or stop on a closed connection now counts as done only if the host answered something; the count of servers and the files on the host decide as before.
- `sleep_wait_holder`: FAIL in all four cases on "refused on the host". Nothing was started, stopped or changed. The pause came after the desktop had started its own 30 s limit for that command, so on going on it gave up by that limit, and the host's refusal was not seen. The desktop now stops one step earlier, when the start command has ended and before the wait command is made, so the command goes out with a fresh limit. The demand stays.
- These two and `sleep_wait_drop`, whose pause moves too, run again, two cases each per chip.

## A reinstall and an update that lose the start lock; added before their first pilot

Starting a server with damaged files installs them again under the start lock, and that install never looked at the start lock again. Main has this fault. The servers and the desktop are built again from the final code: main 12c764e1ee2e, the fix, and the retry on top. The `main_*` rows run the same scripts with the desktop code of that main, without the fix.

| Row, per chip                 | What happens                                                                                                                                                                                           | Pilot |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----- |
| `main_<bun/node>_repair`      | The stopped server's program is gone. One desktop sees that and stops itself before the first command of the reinstall. Its lock's holder is killed; another desktop takes over, installs and starts the server; the first goes on | 1     |
| `main_<bun/node>_promote`     | The same, stopped before the command that replaces the files; somebody had put the program back, so the other desktop only starts the server                                                            | 1     |
| `repair_<bun/node>_<point>`   | Both with the fix                                                                                                                                                                                      | 2     |
| `publish_drop`, `publish_holder` | An update to the next version stops itself when the new server runs and the active-version record is about to be written; the connection is dropped, or only the holder killed; another desktop finishes  | 2     |

- `main_*` PASS means the fault was shown: installed files of the running server changed (number on the disk, size or time) after the first desktop went on.
- `repair_*` PASS: no installed file, no lock, record or process file changed, no upload folder and no install lock is left, the host refused a command of the first desktop, and its start ended as "took over", not as a failed start.
- `publish_*` PASS: no file of the lock, journal, records or server changed. In `publish_holder` the host refused the command.
- All: the same one server before and after, never two at once, the terminals survive, the other desktop is still served. INVALID: not stopped at that point with the lock held, the lock never changed hands, the other desktop not served, or the ssh log does not fit.

Pilot 53313630301 (not counted), judged from its raw files before this was pushed: `sleep_launch_drop`, `sleep_wait_drop` and `sleep_wait_holder` PASS in all 12 cases, two per row and chip. The host refused the wait command in all four `sleep_wait_holder` cases. The final code above has a second commit of the fix, about the install lock after a refused promotion.

Run 53317143990, script fault: all eight `main_*` cases are INVALID and say nothing about main. Swapping in main's `src` deleted the built workspace packages, so the driver of main was never bundled, and the step stayed green because a failure inside an `&&` list does not end a script. `bundle_main.sh` now builds the packages again, runs one command per line and checks every bundle. The rows run again on the servers of that run; limits and judge are unchanged.

The same run, `repair_*` and `publish_*`, read from the raw files: none of the 24 cases says whether the row holds, and no case counts. 16 `repair_*` cases were judged FAIL and 8 `publish_*` cases INVALID. Changed after seeing these results, in the scripts only:

- `repair_*_repair` (8 FAIL): the desktop stopped itself after SSH's own time limit for opening a channel had started, so after waking it gave up before it reached the guard. It wrote nothing. It now stops itself at the log line just before the reinstall.
- `repair_*_promote` (8 FAIL): the host refused the first desktop's promotion, as wanted. But the lab's servers are copied by hand and lacked `.install-complete`, which every install leaves last. So preparing the upload rightly emptied the folder, the other desktop could not start the server, waited five minutes for the sleeping desktop's install lock and then installed the files itself. Those are the changes the judge saw; no server ran at that time. The marker is now there.
- `publish_*` (8 INVALID): the record named a newer app version than the updating desktop, so the update was refused. It would next have been put off because terminals are open. The record now names the version before, and the user insists on the update.
- Run 53319043954, the `main_*` rows alone, had the first two faults as well and was replaced by the next run. Nothing from it counts.

## Result of pilot 53319944023 (not counted), `main_*` and `repair_*`, from its raw files

- `main_*`: the fault is there in 8 of 8 cases. The first desktop replaced every installed file under the other desktop's running server; main's first refusal came 3.1 to 9.0 s after it went on, with the files already replaced. No damage was seen: the same server ran on and answered, the terminals survived. Not tested: a start of the server after that, and a replacement cut off halfway.
- `repair_*`: PASS in 16 of 16. The first command that matters was refused within 0.3 s, no file changed.
- The fix is in main since ee46896b7a21.

- `publish_*`: judged FAIL in 8 of 8, and they say nothing about the guard, because the scene never came about. The new server already ran and had its port, so the other desktop connected to it straight away and never took the start lock. The script looks for the server the record names, which was still the old one, and so never read the terminals through the server. In the `_holder` cases the first desktop also gave up by SSH's own time limit, as in the `repair` rows before. What the raw files do show: one server ran after the update, every shell and program kept its process, and the longest gap in their output was 0.67 s.
- So `publish_*` is **not part of the counted run**. It needs another scene, in which a further desktop also updates, and a new pilot. Until then a pause just before an update writes its record is not tested.

# The second counted run: the final code

Written before the run starts. From here on, judge and rule are fixed.

- Product: main ee46896b7a21 and the six commits of the retry on top, `4e8a398dd493`. The six are the same as in the pilots. Main has moved on by 78 commits, in the server's code too, so all eight servers are built again from the commit that is run.
- All parts of `plan.json`, 82 cases per chip, at most 8 runners.

| Rows                                                                         | Cases per chip |
| ---------------------------------------------------------------------------- | -------------- |
| `before_main-early_1`, `before_publish-main_1`, `before_loop-mid_1`          | 2 each         |
| `before_gaveup_0`                                                            | 5              |
| `two_gaveup`                                                                 | 2              |
| `stopped_old-line`, `slow_starved`, `reused`                                 | 3 each         |
| `late_after`, `late_before`, `moved`, `pace`                                 | 1 each         |
| `switch_builtin-first`, `switch_system-first`, `owner_bun`, `owner_node`     | 2 each         |
| `fence_slow`, `fence_journal`, `fence_open`, `fence_aged`                    | 2 each         |
| `sleep_lock`, `sleep_launch` and `sleep_wait`, each with `_drop` and `_holder` | 4 each         |
| `repair_bun_repair`, `repair_node_repair`, `repair_bun_promote`, `repair_node_promote` | 2 each |
| `lost`, `gap`: counted in the first run on older code, again because they guard a working and a stopped server | 5 and 3 |

- Limits and demands as written above for each row. `fence_paused` was replaced by `fence_open` and `fence_aged`. `main_*` is not counted: it shows the old code.
- Any FAIL or INVALID is reported as it is, even in one case. No row is run again because of its result, only for a script fault that the script itself reports. That takes the place of the earlier line that a row with fewer valid cases is run again in full.
- The change passes only if every case of every row passes, on both chips.

# An update left unfinished

Written while counted run 53322773851 runs and before any of its results was read. It changes no row of that run.

In run 53319944023 the updating desktop stopped with the new server running and the old version still on record, and nobody noticed: the other desktop was served by the new server. What matters is what happens afterwards. By the code, the update's journal already says that the new server was ready, so whoever finishes it goes forward to the new version and never back. This is the same on main; the retry leaves a host with an unfinished update alone.

| Row, per chip    | What happens once only the record is left to write                                                                                                 | Pilot, x64 only |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| `finish_stop`    | The updating desktop is gone. The new server gets SIGTERM, then another desktop clicks Connect                                                     | 1               |
| `finish_kill`    | The same with SIGKILL                                                                                                                              | 1               |
| `finish_running` | The new server runs on. Somebody clicks Update again, then the app's own later check runs (45 s after a connect in the app, at once here)          | 1               |
| `publish_drop`   | The updating desktop sleeps and its connection is dropped. The new server gets SIGTERM, another desktop connects and finishes, then the first wakes | 1               |
| `publish_holder` | The same with only the lock's holder killed, so its next command still reaches the host                                                            | 1               |

- PASS: the record names the new version, exactly that one server runs, no journal and no lock are left, the other desktop is served, the terminals survive. From then on no file of the lock, records or server changes. `finish_running`: the new server is never restarted. `publish_holder`: the host refused the sleeper's command.
- INVALID: the update was not left unfinished with the new server running and the old version on record, or the lock never changed hands.
- What the click on Update answers in `finish_running` is written down, not judged.

Changed in the script: the desktop stops itself when the command before the record's has ended, so SSH's time limit for the next one has not started.

Changed after seeing pilot 53328629998, x64, not counted. `finish_stop`, `finish_kill` and `publish_drop` FAIL there on one line only: what the daemon still held of the fast terminal did not reach back before the daemon changed. It keeps about 1000 lines, some 21 s of that terminal, and the look came 29 to 70 s after the change. Nothing was seen to be lost, but nothing was shown either. Script and judge only:

- One more look right after the update has stopped, before its lock is lost and before the new server is ended. All five rows have it.
- This look must reach back before the daemon changed, for both terminals, without a gap. The later looks need not, if they came too late for it. Every other line of "the terminals survive" stays.
- New, and also needed: from this look to the next the daemon and the programs are the same processes with the same start times, and the slow terminal's lines, all looks taken together, have no gap from line 1 to the last look.
- Lines of the fast terminal that are in no look are written in the result as UNPROVEN, with their numbers and seconds.
- INVALID: that look is missing, came too late, or the old daemon still ran.

If the pilot passes, all five rows are counted in a run of their own on both chips, 4 cases each for `publish_*` and 2 each for `finish_*`, with this rule unchanged.

# Counted run 53322773851: not passed

`two_gaveup-1` on arm64 is a FAIL and a fault of the product. Two desktops acted on a server that had given up. One moved the host to its Node server, and lost the start lock to the other one for about 60 ms before it could start that server. It did not try again, the other one found nothing left to do, and the host stayed without a server until the script itself asked it something 357 s later. The remaining jobs are read for further faults only; nothing of this run counts.

The change: a move to the Node server is finished only once that server has been ready. Until then any desktop's retry starts it. Everything that decides this is read under the start lock right before the start: the record, the failure mark, no unfinished update, no running server, no ready line. The move removes an old ready line under the same lock, so no times are compared.

`owner_node-2` on arm64 is INVALID, a fault of the script: the dead server's number was not reused, so 23 of 47 questions were asked. No wrong CLEAR among them. The script set the kernel's last number to one below the wanted one and then started its process. Something else started in between, got the number and kept it: one try, then 11,922 looks in 120 s with the number taken.

Changed in the script after that result, for `owner_*` and `reused`: `spawn_at.py` asks the kernel for exactly that number (`clone3` with `set_tid`), so nobody else is led to it. If it is taken, the script still waits up to 120 s, and now records who has it. What passes is unchanged: the same 47 questions, the same 3 s, the same judge.

Before it is counted, the new step runs once on real machines, not counted, with the servers of run 53322773851: `owner_bun`, `owner_node` and `reused`, one case each per chip. It is proven if all six cases PASS and each `reused` event names exactly the dead server's number.

Servers for the next counted run are built ahead of it in a run of their own, from the product code rebased onto main `f7a4e394f7d4`. They count only if the product code of the counted run is the same as in the commit they were built from; otherwise they are built again.

# Between the move and the start of the Node server

Written before its first pilot. Every case: a Bun server gives up its start, and a desktop that has moved the host to the Node server stops itself right after it gave the start lock back.

| Row                | What happens then                                                                                                                                                                                               | Must follow                                 | Pilot, per chip | Counted, per chip |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | --------------- | ----------------- |
| `handover_overlap` | The failed case step by step: the other desktop had looked before the move, now gets the lock and stops with it; the first asks for the lock; 0.5 s later the other goes on, finds nothing to do and gives it back | One Node server, both desktops back         | 2               | 4                 |
| `handover_busy`    | Somebody else has the real start lock for 25 s and does nothing with it; the desktop goes on after 1 s                                                                                                           | One Node server, the desktop back           | 2               | 4                 |
| `handover_gone`    | The desktop is killed there                                                                                                                                                                                     | The other desktop starts the Node server    | 2               | 4                 |
| `handover_stop`    | The user clicks Stop in the other desktop, up to three times until it says stopped; then the desktop goes on                                                                                                    | For 300 s nothing starts, no server on record | 2             | 2                 |
| `handover_idle`    | The Node server is started, is ready, and ends cleanly as after idling; then the desktop goes on                                                                                                                 | For 300 s nothing starts                    | 2               | 2                 |
| `broken_node`      | No stop: the Node server cannot start either. Nobody asks for 25 minutes; then it can start again, 330 s more pass, and the user clicks Connect                                                                  | At most three starts, none later, and the Connect brings the host back | 1 | 2 |
| `refused_node`     | The same, but somebody holds the Node server's launch lock, so the host refuses each launch before anything runs; the lock is free again after the 25 minutes | The same, counted by the start commands the desktop sent | 1 | 2 |

Added before any of these rows ran, after a review of the change: a start that fails three times is not tried again by that desktop until somebody clicks Connect. The crash brake alone does not ensure it: it looks at ten minutes only and does not count a launch that the host refuses. Both are INVALID with fewer than eight looks in that time; `refused_node` also if the Node server ran, `broken_node` also if the host refused a launch there. The brake's own ten minutes lie within the 25.

- Time limit: 180 s from the moment the host is free again: one try at the 60 s pace, 35 s until the dead server's lock may be taken, one more try and a start. Nobody clicks anything.
- PASS also needs: never two servers at once, one Node server at the end after at most two starts, every desktop that is left signed in, the terminals survive (`stop` and `idle` have none: a Stop is refused with terminals open).
- INVALID: a desktop did not stop at the wanted point, with the record and the lock as they should be there; nobody asked for the lock while it was held (`overlap`, `busy`); fewer than three looks in the 300 s of `idle`.
- The same rows with the desktop code before this change, x64, two cases each: `overlap`, `busy` and `gone` must FAIL, or they prove nothing. `idle` may fail there too. `stop` is not run there, since nothing may start.
- The pilot uses the servers of run 53322773851: the change is in the desktop only. The counted run gets new ones.
- The rows for an unfinished update run in the same pilot, with the new desktop code, in place of run 53323570439.

Changed after seeing pilot 53328629998, arm64, not counted: `handover_stop` and `handover_idle` are INVALID in all four cases, a fault of the script. Both desktops try to move the host, only `a` was told to stop itself after it, and `b` was faster each time. Now whichever moves the host stops itself, as in `handover_gone`, and the user clicks Stop in the other one. What must follow is unchanged.

The repeat, not counted: the five rows of an unfinished update once per chip, `handover_stop` and `handover_idle` twice per chip, with the servers of run 53335755517. Together with the rest of pilot 53328629998 and the proof of the reused number it must be clean before the counted run starts.

Servers of run 53335755517, built from commit `b1bf92c07b5c`, whose product code is that of `ce00500b46ad`. SHA-256 of each package as uploaded:

| Package | SHA-256 |
| --- | --- |
| `server-bun1-arm64` | `9a2977f8d00b292ba056ee5d380de0a209770149cd8ca1e9f1cb2a353ca07d1b` |
| `server-bun1-x64` | `cb73f18432638403444ab1ede3d88414dd07ada4584146ffcb1041e98adced78` |
| `server-bun2-arm64` | `1d681702d4aaabd4fe3c69a7756b2f1f737b3068cae0e17fd8444e04c6de70ea` |
| `server-bun2-x64` | `b8eb249b4827acc8a4c0f7456fc5adfa2ff8aaea25894c4d8ff666d16b278b5b` |
| `server-node1-arm64` | `df0288e4e7087b3ec369ad5ef8fa7f754e44ae5e5771ccbd71876efb94219729` |
| `server-node1-x64` | `c19270fedf4b6c2248cc7928370d5fe015d88836fd3b8b75071f74c231e88875` |
| `server-node2-arm64` | `9f05ae13a173c083556f7975bda126037877ffae14e840fa6fc7a54060d4a2ab` |
| `server-node2-x64` | `73d978370d069754a1bb73dcbe625e5b929a05f0939595027c9e94d97734d78c` |
