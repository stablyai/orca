# Does a full terminal swallow a Ctrl+C? Written before any run

The event: a flooded terminal ignored six Ctrl+C presses over six minutes. Its daemon was Node with node-pty.
124,920 later presses never found node-pty's queue in use, so they say nothing about that queue.

## Part 1: node-pty alone (`node-pty.mjs`), the pinned and patched copy, no Orca

Every write call on the terminal is recorded with its result, so nothing is inferred. For every press the file holds: output
bytes in the 100 ms before it (the flood is live if above 0), the foreground group, what waited in node-pty's queue, the write calls
that failed with "try again", when the Ctrl+C byte itself was taken, and when the prompt came back.

| Case   | Terminal at the press                                                               | Presses |
| ------ | ----------------------------------------------------------------------------------- | ------- |
| empty  | `yes` floods, nothing waits. The control                                            | 200     |
| noline | `yes` floods, 8 KB typed without Enter                                              | 50      |
| full   | `yes` floods and never reads; whole lines typed until the system refuses more       | 50      |
| paste  | the same, but 8 KB pasted at once, so the Ctrl+C waits behind the rest of the paste | 50      |
| late   | a program floods, refuses input for 1 s, then reads all of it                       | 200     |

A press is ignored when no prompt came in 5 s. Then: is the byte still in the queue, is a retry planned, and does a direct write to the
same terminal, past node-pty, get "try again" too?

| Seen                                                          | Then                                                                                |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `empty` ignores a press                                       | the test is broken, no verdict                                                      |
| `full` or `late` never got "try again"                        | the queue was not exercised, no verdict for that case                               |
| ignored, a direct write is taken, or no retry is planned      | node-pty is at fault: it holds back a byte the system would take                    |
| ignored, the byte was taken, the program is in the foreground | not the queue: the system took Ctrl+C and gave no signal                            |
| ignored, still retrying, and the direct write is refused too  | the system refuses Ctrl+C on a full terminal, for every writer. node-pty only waits |
| `late` always stops, each byte taken once                     | node-pty's queue delivers once there is room                                        |

This proves what a full queue does. It proves the cause of the old event only if that terminal also had a full queue then,
which needs about 1 KB of unread input; the measurement typed 24 bytes before that press. That is said with the result.
The same table is used for Linux.

## Part 2: through the servers, same arms as before (NN, NB, BN, BB)

1. **full, paste, empty** through the client, 30 presses each per arm: does the same happen with the Rust host?
2. **The old round**: three servers up, second terminal open and used, the round's own work printed first (about 400 MB), then 18 presses
   with the old wait of 600 to 900 ms, servers fresh every round. Bun/Node arm in every round.

Every press keeps the flood bytes, the foreground group and each step's time, also when it worked. A press without a live flood does not count.
The table of `lab/ctrlc/RULE.md` places an ignored press. No event in part 2.2 gives only an upper bound.

## After part 1

- `late`: a press whose byte was taken and that did nothing within 5 s was filed as an error by the script (the program was gone when it
  tried to signal it). By the table these are ignored presses in the row "the system took Ctrl+C and gave no signal". 10 of 200 on the Mac, 1 of 200 on Linux.
- That program was written in Python. `bare.py` repeats the case without node-pty, with that program and with one in C that keeps the default
  action. Lost presses with C too: the system lost the signal. Only with Python: the test's program did.
- `bare.py` also finds how many unread bytes are enough, and which ways to stop the program still work then.
