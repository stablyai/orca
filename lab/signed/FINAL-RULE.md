# Rule: the final head of PR #90396

Written on 28 December 2026, before any run of it. `final` is `8979319167c`, `old` is `6e424de1b99` (helper without the fallback work), `before` is `6bedc875a29` (main). The rest of the runs on `old` (signed Macs after the first two and one in progress, and the fallback run, which had started no round) were cancelled because they no longer say what will ship. The before/after run 52384655030 stays as planned and speaks for `old`.

## 1. Broken helper, both chips

Five chats per server, no load, about 90 minutes. Servers: `before`; `final`; `final` with its package changed (helper missing, not executable, altered); `final` with an intact package and a stand-in helper (not a program, exits, kills itself, hangs, and on Intel the other chip's); `old` with a stand-in that exits, as a control. A chip needs 10 complete rounds.

Passed if, for every broken `final` server:

1. it starts, and no chat fails;
2. in every round reads succeed in its own process, and its median ownership check is not longer than on `before`; for "hangs" at most 2.5 s, whichever is larger;
3. the altered helper is never started;
4. its log names the reader in use and the reason, without a path or user name.

And for the working helper on `final`: no failed chat, median check below 0.5 s, no refused read, the helper in use.

The control must show refused or missing in-process reads. If it does not, the run cannot tell the two heads apart.

## 2. The shared reader code: main against `final`

One small program with the reader code of each, under the server's Node, a compiled Bun program, and the signed Mac app. Same answers wanted from both, and the same number of `/bin/ps` starts, for a working helper (also after its idle stop at 60 s), and for a helper that greets and then hangs, which must stay "stalled" without `/bin/ps` or the built-in reader. For a broken helper, `final` must answer at least as many reads, no slower than main plus 0.1 s. (Node on main ships no helper, so there the comparison is with its stand-ins.)

## 3. Signed build of `final`

Part A of RULE.md again on all five Macs, with the lost helper added as a condition: after it is deleted the server must start and answer five chats. The new checksum file must name the signed bytes, for both chips.

# Added on 29 December 2026 (UTC), before any result of the final head was read

## 4. No helper outlives its server, both chips

The before/after run looked 2 seconds after the stop signal, while servers were still shutting down, so it could not answer this. Now each server's process must be gone first; then its helpers are looked up 2, 10 and 30 seconds later, by process number and start time.

Ten servers for each way to end, each with a helper running at that moment: a normal stop; `kill -9` just after five chats started; `kill -9` while they are starting; an SSH connection cut (`kill -9` of the client) with the server in that session. If the server survives the cut, its helpers must still belong to it and be at most two, and it is then killed with `kill -9` and judged like the others. The terminal daemon lives on by design and has a helper of its own; it is killed with `kill -9` afterwards and judged the same way.

Passed if no helper is left at 10 and 30 seconds. One still there at 2 seconds is named. A server without a helper at the moment it ended does not count, and each way needs at least eight that count.

On the signed Macs the same is looked at once with the real app: SSH connection cut, 30 seconds, then the server killed.

## 5. Confirmation of the normal case, both chips

`before` and `final` side by side in random order, half of the rounds under load, two Macs per chip for up to 90 minutes. At least 60 complete rounds per chip. Passed if `final` has no failed start and no refused read, its median check is below 0.5 s, and its median time until all five have answered is not longer than on `before`. `before` is there to show that failures could be seen: with fewer than 5 there, that chip says nothing about preventing failures. The process snapshot at the end of a round is ignored; part 4 answers that.

# Added on 29 December 2026 (UTC), after the first broken-helper run (52394367621) was read

## 6. Intel again

That run gave Apple 13 complete rounds and Intel 9, one short of the 10 that part 1 asks for. All conditions of part 1 held in those 9. It also had one reading outside part 2: the Bun program with a missing helper took 991 ms in its third step on `final`, 8 ms on `before`; Apple 12 and 7 ms. The code of both starts `/bin/ps` the same way there, so no cause is known.

A new Intel run, judged alone and by part 1 as written, for up to 130 minutes. Its rounds are not added to the first run's.

Before the rounds, the Bun program with a missing helper runs 30 times per side in turn. "Slow" is a third step above 500 ms. It is a slowdown by the change if `final` has at least 3 more slow runs than `before`, or a median third step more than 0.1 s longer. Otherwise the 991 ms stays reported as one unexplained reading.

## 7. The Mac app's reader again, both chips (added after the signed run 52413922169 was read)

Two things were wrong with the reader comparison in the signed app. (a) The lab linked only the unpacked half of the app's `node-pty`, so neither side could load the built-in reader and both used `/bin/ps`. (b) In step 2, four reads with a limit of 2 s come 2 s after four others, while `/bin/ps` may start once a second: the fourth gets its turn after about 1.99 s. `final` lost that read in 3 of 31 such steps (macOS 27 twice, macOS 15 Intel once), `before` in 1 of 38. As worded, part 2 is therefore not met on those two Macs.

- **App:** the same cases with the app's own packaged modules. First a probe must show that `node-pty` of the app offers `readProcessTable`. Then part 2 as written: `ok` and `stalls` the same as main, in every broken case at least as many answers, no slower than main plus 0.1 s.
- **Timing:** Node without `node-pty`, helper exits, 25 runs per side and pause, in turn, pauses of 1.90, 1.97, 2.00, 2.03 and 2.20 s. If it is only the edge of the limit, nobody loses a read at 2.20 s and both sides lose one nearly always at 1.90 s. It is a loss by the change if `final` loses a read at 2.20 s, or more runs with a lost read over all pauses together (Fisher, one-sided, p < 0.05).

## 8. The terminal daemon's helper, both chips (added after run 52409570547 was read)

Part 4 passed for the servers, but every daemon had already ended by itself when it was looked at, since it held no terminal. So nothing is known about its helper. Ten servers per way, each with two terminals open and the daemon's own helper running: the server is killed with `kill -9`, then the daemon with `kill -9` or with a normal stop. Its helper is looked up 2, 10 and 30 seconds after the daemon is gone. Passed as in part 4: none left at 10 and 30 seconds, one at 2 seconds is named, at least eight per way that count (daemon alive with a helper when it was ended).

**Second try of the app part.** Run 52427410977 answered the timing part. In the app part the probe failed: the app keeps `node-pty` in `Resources/node_modules`, not in its archive, so again only the `/bin/ps` way was seen. The same rule applies; the script now stops if the probe fails.

## 9. Does a server stop more slowly than on main? (added after the second Intel run 52422358335 was read)

That run passed part 6, but one round could not start: the server of the round before, told to stop, was still shutting down 3 to 5 seconds later and held its data folder. The lab only waits 1.5 seconds, so this says something about the lab. But servers of `before` leave no trace in the leftover check (they have no helper), so it is unknown whether both stop equally fast.

`before` and `final` side by side, both chips, five answered chats each, then a normal stop: at once, and after four minutes without use. Three servers per side stop at the same moment, 15 per side and case. Measured: signal to process gone, up to 60 seconds. Passed if no server of `final` takes over 60 seconds, its median is at most 0.5 s longer than on `before`, and its longest time at most 2 s longer than the longest on `before`.
