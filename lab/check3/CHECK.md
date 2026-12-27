# Targeted check: is the arm64 Bun server still not clearly slower than Node?

Written before any measured job. Study 2 measured commit `9bb20dbc2fe`. Since then main changed code in measured paths, above all #86051 (terminal output batching, screen copy, parser) and #85545 (reading waiting terminals).

**What a result means**

- **Pass:** no clear slowdown since Study 2. It is not a new proof, and Study 2 stays the only one.
- **Miss:** we investigate before arm64 is switched on for anyone. It does not cancel Study 2 by itself.

## Servers

Four, in every round, on the same machine:

| Name                | What it is                                                                                                                                                                                    |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `nodeNew`, `bunNew` | Node and Bun, both built from the ARM pull request's merge commit: main with #82799, plus the arm64 switch. Commit: `7a85a625d2d10fdd98d2276317900c0809248c22` (#86510 on main `c1b8dbdee9b`) |
| `nodeOld`, `bunOld` | The very programs Study 2 measured (run 52034973670): its Node, and its Bun with #82799 (`bunkw`)                                                                                             |

The old pair is there because #86051 changes Node as well. It shows directly how far each of them moved, on the same machine in the same round. The client is built from the merge commit and is the same for all four.

## Size

12 jobs of 20 rounds, at most 8 at a time. The harness is Study 2's (`perf.mjs`); only the server names and folders differ. One number per job and row, mean over jobs, 95% t interval (12 jobs: 2.201). No extension and no second attempt.

## Rule 1: `bunNew` against `nodeNew`

Study 2's Bun limits, unchanged, on the same rows: the interval's upper end plus the instrument limit within the margin, and its lower end plus the instrument limit at most the lower-end limit. All four memory numbers at or below Node, idle, after work and at peak. No failed operation and no wrong or early dialog answer from `bunNew`.

`bunOld` against `nodeOld` is judged the same way. Study 2 already showed that it passes. **If it misses here, this check cannot be trusted, and it is reported as "no answer".** So is a job without its 20 rounds, a failed round, or a failed operation or wrong answer from a Node server.

## Rule 2: did Bun and Node move differently?

For each row and job: (`bunNew` - `bunOld`) - (`nodeNew` - `nodeOld`), relative to `nodeOld` where the row is in %. A row is reported as **moved differently** when its 95% interval leaves out 0. With 24 rows, about one will do so by luck, more likely several related ones together. A row is called **large** when the difference is also above the instrument limit (1% for CPU and starts, 5 MB for memory). This matters for x64 too, but it is measured on arm64 only.

This rule compares the two commits, so it covers everything on main between them. It cannot say that #86051 did it. That would need a build without #86051.

## What it cannot detect

**It cannot detect a slowdown of 0.3 ms**, the size that failed `bun` in Study 2. Worked out from Study 2's own data, for 12 jobs of 20 rounds with one Node server:

| Row                     | Half of the interval | A slowdown it catches 8 times in 10 |
| ----------------------- | -------------------- | ----------------------------------- |
| Typing in flood p50     | 0.29 ms              | 0.9 ms                              |
| Typing in flood p95     | 0.53 ms              | 0.75 ms                             |
| Ctrl+C p50              | 0.42 ms              | 1.1 ms                              |
| Ctrl+C p95              | 0.74 ms              | 1.0 ms                              |
| 50 MB output            | 0.9%                 | 1.8%                                |
| Colour output           | 1.2%                 | 1.7%                                |
| Agent output            | 1.0%                 | 1.4%                                |
| Prompt detection        | 0.6 ms               | 3.4 ms                              |
| 50 MB server CPU        | 1.2%                 | 2.6%                                |
| Agent output server CPU | 3.9%                 | 6.4%                                |

A loss of part of Bun's lead does not miss rule 1 as long as Bun is not slower than Node; rule 2 shows it. The first round after unpacking can read too much private memory (unwritten program files), so the files are written to disk (`sync`) before the first round.
