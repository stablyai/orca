# A Ctrl+C that a flooded terminal ignored: what the runs must show

Written before any run. The event to find again: Mac server measurement, macos-15 job 10, round 4. One terminal kept
printing after Ctrl+C and after five more presses over six minutes. Bun server, terminal daemon on Node, once in 9,055.

## Arms

| Arm | Server                                                                      | Terminal daemon                                                  |
| --- | --------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| NN  | Node                                                                        | Node                                                             |
| NB  | Node                                                                        | Bun, `orca-daemon-runtime`, the file `macos-daemon-v4` would run |
| BN  | Bun                                                                         | Node: the pairing in which it happened, added for that reason    |
| BB  | Bun                                                                         | Bun, the server's own file                                       |
| raw | none: a bare pty with the same bash, read at once (`fast`) or late (`slow`) | none                                                             |

All four Orca arms are one build of current main plus the Mac build parts of the server branch and the log lines.

## One press

`yes 1234567890123456789`, a random wait of 150 to 750 ms, Ctrl+C, prompt back, 100 ms. New server, daemon and shell
every 90 presses, arms in random order, one arm at a time per machine. A press is **ignored** when no prompt came in 10 s.
The slowest press that worked in the measurement took 0.58 s.

## How many

At 1 in 9,055, 27,000 presses miss it with a chance of 5%. So: at least 27,000 presses per Orca arm on Apple chips.
Linux gets the same arms, as many as fit. raw: at least 50,000 on macOS and on Linux.

## What each log line says, and what counts as proof

Every Ctrl+C is logged with a time where the client sent it, the server received it, the server passed it on, the daemon
received it, the daemon handed it to the host, and the host wrote it to the pty, with the terminal's foreground group then.
A block of 90 only counts if each line is there once for each press that worked.

One ignored press is enough to name the place, because the lines and the snapshot are facts and not rates:

| Seen                                                                         | Then the cause is                                                                     |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| a line is missing                                                            | between that step and the one before: ours                                            |
| host wrote it, `yes` is not in the terminal's foreground group               | the shell or the kernel never gave `yes` the terminal: not the server, not the daemon |
| host wrote it, `yes` is in the foreground group and alive, terminal has ISIG | kernel or program: `kill -INT` on `yes` and its signal masks decide                   |
| host wrote it, terminal has no ISIG                                          | the terminal's mode: the shell, or whoever set it                                     |

After an ignored press the script presses again the same way, through the RPC and through a second viewer, and last sends
SIGINT to the exact `yes` process, with a snapshot before.

- **Not Bun**: raw or NN shows the same kind of event (same row of the table).
- **Bun server** or **Bun daemon**: a missing line on that side, in an arm that has it, and none in the arms without it.
- An event only in one arm is not proof by its count: one or two events differ from none by chance. Only the row counts.
- **No event anywhere**: the cause stays unknown. Then only this is known: each arm's rate is below 3 / presses (95%).
- Nothing here can turn a switch on.

## Added after the first try, before any main press

- **The host is not the same in all arms on a Mac.** A Mac's Node server has no `orca-terminal-host`: its Node daemon writes
  with node-pty. A Bun daemon always writes through `orca-terminal-host`. So NN and BN test node-pty, NB and BB the Rust
  host. On Linux all four use the Rust host. The failed terminal was therefore a node-pty one.
- node-pty's write gets the same log line, and a line when the terminal takes nothing. It has no foreground group; the
  snapshot has it.
- An ignored press only in NN or BN with the line missing, or with only "busy" lines, places the fault in node-pty's queue.
- The main run starts only if every arm ran the wanted server and daemon, each press left each line, and the medians of
  logged presses are on average at most 2 ms above unlogged ones.

## The bare loop, run again

Run 52151805438 is worthless: all presses were ignored on both systems, because the workflow started the loop with `&`,
which makes a program and its children ignore Ctrl+C. The loop now restores the default and stops if no press works at all.
Nothing else changed, and no result of an Orca arm was known when this was written.
