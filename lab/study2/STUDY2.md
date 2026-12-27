# Study 2: arm64 Bun server. DESIGNED AFTER SEEING STUDY 1 FAIL

**Status: frozen before the first measured job. No measured job has run.** Study 1 (`VERDICT.md`) stays "not proven" whatever this finds. Any report must call this a second study, designed with knowledge of Study 1's failure and results.

- Only new data. Study 1's 24 jobs are never pooled with it. They were used here only to size it.
- One fixed sample. No extension, no second attempt, no early look.
- Before the first measured job, this file, the harness and the analysis script are committed (`FROZEN.sha256`), and so is the hash of every program (`programs.sha256`). Each measured job checks both before it starts.
- `gate2.py` applies every rule below. Where this text and the script differ, the stricter reading counts and the difference is reported.

## Servers

The same four: `nodeA`, `nodeB` (identical), `bun` (the server that would ship), `bunkw` (the same plus #82799, `keywords.patch`).

**All are built once from commit `9bb20dbc2fe23b847fd29f55540165a12ea22a71`**: main `67f2018f894` plus the arm64 switch. It is the commit intended to merge. The build checks that commit out by itself, with the publish workflow's own steps and the browser driver in the package. Nothing from the scratch branch goes into the servers.

An earlier freeze (`6c15be777e2`, build `69f78e9426d`) was dropped before any measured job, because main had changed a measured path (#85346).

**If main changes a measured path between this commit and the merge, the report lists each such change.** It is not hidden, and the study is not run again to chase it. Measured paths are:

- `src/main/runtime/terminal/` and `src/shared/terminal/` (output, input, stream, dialog detection, waiting)
- `src/main/runtime/rpc/` outside `methods/`, `src/main/runtime/rpc/methods/terminal/`, and `src/shared/remote-runtime/` `control/`, `e2ee/`, `protocol/`, `requests/`, `rpc/` (how output and keys reach the client)
- `src/main/daemon/`, `src/main/pty/`, `src/main/orcad/daemon/`, `native/orca-terminal-host/`, `native/orca-sidecar/` (the terminal daemon and its link to the server)
- `src/main/orcad/main.ts`, `src/main/orcad/` `serve-startup/`, `runtime-launch/`, `host-runtime/`, `native-runtime/` (start and idle memory)
- `config/.bun-version`, `config/scripts/orcad-distribution/` `server-bundle/` and `template/`, `pnpm-lock.yaml` (how the server is built)

Anything else on main can still change start time or memory a little, because it is in the same program. The report gives the number of such commits.

## Faults fixed

| Fault in Study 1                                                         | Fix                                                                                                                                                                                                                   |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wait and command raced, so the command's echo could answer               | The wait is sent first and the command 150 ms later. The dialog is printed by a script file, so its words are never in the echo                                                                                       |
| Text cut inside an escape sequence, which ate the heading's first letter | Text is cut after a whole plain paragraph, checked when it is made                                                                                                                                                    |
| First server in a step is ~0.45 ms slower at p95; order was only random  | Balanced blocks of 4 rounds: in every step each server is 1st, 2nd, 3rd and 4th once, and follows each other server once. Letters are redrawn at random for each block and step. Start order is balanced the same way |
| Folder name and memory-reading order were fixed per label                | Folders are named s1 to s4 and dealt at random each round; memory-reading order is random                                                                                                                             |
| Port, CPU core and exact start time were not recorded                    | All three are recorded outside the timed part. For diagnosis only, never for excluding data                                                                                                                           |
| p95 pooled fast and slow runners                                         | p95 is worked out inside each job, then averaged over jobs                                                                                                                                                            |
| Ctrl+C p95 was the noisiest row (6 presses a round)                      | 18 presses a round                                                                                                                                                                                                    |
| Colour output was one short run a round                                  | 3 runs a round, median used                                                                                                                                                                                           |

## Memory, with children

**Correction:** Study 1 did not count children. Its private and total numbers are for the server process only. So "with children, same as Study 1's read" cannot be had in one number, and this study records four, idle, after the work and at peak:

| Number                              | What it is                                                                                                                                                               |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Private, server                     | Study 1's private number                                                                                                                                                 |
| Total, server only                  | Study 1's total number                                                                                                                                                   |
| **Total with children, files once** | **The main total.** The server, the terminal daemon and every process under them: all their own memory, plus each shared file once, at its largest                       |
| Total with children, plain sum      | The same processes, `Rss` simply added up. This counts Node's program file twice for a Node server (server and daemon), which flatters Bun, so it is not the main number |

**A Bun server must be at or below Node on all four, at all three moments.** The terminal daemon is Node on every server, so it adds about the same to each. At peak, own memory is the highest of reads 100 ms apart and the files are read right after.

## Statistic

One number per job and row: p95 of the job's samples, or the median over rounds of the paired difference. Output rows are a percentage of Node. The result is the mean over jobs with a 95% t interval. The job is the independent unit, so anything fixed for one machine is counted properly.

## Control rule

Study 1 asked whether the interval includes 0. That gets harder to pass with more data and says nothing about size. Here the instrument must be proven accurate enough for the decision: **the whole nodeB - nodeA interval must lie inside the limit, on all eight rows.**

| Row                 | Instrument limit | Bun margin (unchanged) | Bun lower-end limit (unchanged) |
| ------------------- | ---------------- | ---------------------- | ------------------------------- |
| Typing in flood p50 | ±0.5 ms          | 5 ms                   | 1 ms                            |
| Typing in flood p95 | ±1 ms            | 10 ms or 10%           | 1 ms                            |
| Ctrl+C p50          | ±0.5 ms          | 5 ms                   | 1 ms                            |
| Ctrl+C p95          | ±1 ms            | 10 ms or 10%           | 1 ms                            |
| 50 MB output        | ±0.5%            | 5%                     | 1%                              |
| Colour output       | ±1%              | 5%                     | 1%                              |
| Agent-shaped output | ±1%              | 5%                     | 1%                              |
| Prompt detection    | ±2.5 ms          | 25 ms                  | 5 ms                            |

Each limit is at most a fifth of the row's margin and never above its lower-end limit.

**This is a different kind of control rule, and Study 1's failed row (+0.07 to +0.41 ms) would fit inside it.** That is the main reason to treat a pass here with care, and the owner should be told.

## Bun rule: stricter than before

The instrument's error is charged to Bun. For each Bun server and row:

- upper end **plus the instrument limit** is within the margin
- lower end **plus the instrument limit** is at most the lower-end limit

A failed operation leaves its round out of that one row. One failed operation on a Bun server fails that server; one on a Node server fails the control. Study 1 had none in 1,326 rounds.

Unchanged: server CPU for 50 MB and agent output (upper 5%, lower 1%); first and second start within 10%; private memory idle, after work and at peak at or below Node.

New and stricter:

- **Total memory**, by all three total numbers above, is at or below Node idle, after work and at peak.
- **Dialogs:** each has one expected answer, fixed now: `agent-trust-workspace` and `agent-update-prompt`. One wrong answer from a Bun server fails that server. One wrong answer from a Node server fails the control. Early means before the script starts to print the dialog.

## If the control fails

The study is over and arm64 stays on Node. **One diagnosis is named now, and it cannot change the verdict:** for each control row that failed, `nodeB - nodeA` of each round is fitted (least squares) on the differences between the two servers in place in the step, start place, start time, folder number, port number, and share of time seen on CPU cores 1 and 2. Errors come from leaving out one job at a time. It reports what each factor explains and what is left over. Any other look at the data is called exploration.

## Which server ships

`bun` ships if it passes. #82799 is needed only if `bun` fails and `bunkw` passes. Anything worse than Node is listed.

## Size and chance of failing by luck

**48 jobs, 40 rounds each** (1,920 rounds, 34,560 Ctrl+C presses and 3,840 dialogs per server). Simulated by resampling Study 1's 24 jobs, scaled to this size:

| If the truth is                                            | Chance of failing by luck, all eight rows together |
| ---------------------------------------------------------- | -------------------------------------------------- |
| Node servers identical, extra colour runs do not help      | 4.9% (nearly all from colour output)               |
| Node servers identical, extra colour runs help as expected | under 0.1%                                         |
| Bun exactly equal to Node on every row                     | about 10% per Bun server                           |
| Bun as good as it looked in Study 1                        | under 0.1%                                         |

- An instrument that is really off by the full limit on a row passes that row about 2-3% of the time.
- 36 jobs would give 15% instead of 4.9%, so 48.
- These figures assume Study 1's noise. They leave out dialogs: Study 1's harness faults should be gone, and all 64 answers in the shakedown were right, which cannot rule out a rare fault.

## Running it

1. **Shakedown, 1 job of about 30 minutes.** 8 rounds. `gate2.py --shape` prints only errors, dialog answers, whether the order was balanced, and round time. **Done: run 52034973670, on the frozen programs.** 8 rounds, 188 to 192 s each, no failed operation, order balanced, all 64 dialog answers right and none early. Before it, one round on a local x64 machine with older builds was used to find harness faults. Its data is deleted on the runner and never uploaded. Faults found here may be fixed and the shakedown run again; after it, nothing changes.
2. **48 jobs** at a fixed 40 rounds each, 200-minute limit. They start when the frozen commit is pushed to `nwparker/scratch-bun-server-arm-study2-go`, and at no other time.
3. A job lost to the CI service before its first round may be restarted once, before any result is opened. If any job still lacks its 40 rounds, or a round fails (the harness stops that job at once), the study is void and reported as "not proven".
4. All results are opened together, once.

## Cost

About 190 s a round in this shakedown and 214 s in the one before the rebase, so 2.1 to 2.4 hours a job.

- **48 jobs, about 100 to 115 arm64 runner-hours.** Study 1 used 24 jobs and about 60 hours.
- About 7 to 8 hours of waiting, because at most 20 jobs run at a time (`max-parallel`).

## What it still would not show

- Real arm64 machines, or servers that run for days.
- Real detection speed: that row mostly times a 2-second poll, so it can only catch a gross fault.
- The cause of Study 1's p95 gap. It was not found, so it could come back; the balanced order removes only the small part that is understood.

## Checks of the analysis script

`gate2.py --self-test` runs the full rule on made-up data of the real size with known answers: a clean pass, a control that must fail, void cases, each way a Bun server can fail, and a slowdown that the diagnosis must find.
