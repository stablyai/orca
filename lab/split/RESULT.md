# Server code in several files: parked, 2026-12-29

**Decision (coordinator): no PR.** It works, but both memory savings are short-lived in common use, and about a second at each install doesn't justify another bundler for the server while people move to the Bun server, which doesn't need this.

Prototype: branch `nwparker/orcad-split-server`, commit `3dfc922bf53`, on main 3501a161685. Numbers are from sizing runs on Linux; nothing was judged by a pass rule. Memory is private memory (Private_Dirty).

## What it does

Rolldown instead of esbuild for the Node server only. Code that no idle server needs sits in its own files, stays open from the start, and is checked and loaded on first use. Code nobody has sorted goes to the client file.

## Gains

|                                                              | main          | split                 |
| ------------------------------------------------------------ | ------------- | --------------------- |
| No client, 40 s after start (52455387955, first grouping)    | 249–261 MB    | 34–56 MB less         |
| Real desktop over SSH, connected, nothing open (52475831559) | 493 MB        | 106 MB less           |
| Four terminals just opened                                   | 529 MB        | 107 MB less           |
| Four terminals, 60 s later                                   | 290 MB        | 18 MB less, not clear |
| Quiet after work                                             | 395 MB        | 12 MB less, not clear |
| Installing again on a clean host until the first answer      | 12.6 / 14.3 s | 1.2–1.5 s less        |
| Starting an installed server until the first answer          | 2.39 / 2.81 s | the same              |

## Limits, and why it is parked

- The 100 MB last about two minutes on a server that goes quiet: then the idle hand-back (#79078) returns most of it on main too.
- A server over SSH stops itself after 15 minutes without a client, terminal or job. So the saving without a client lasts longer only where something keeps the server running.
- Once people work, nothing clear is left.
- The Bun server gains nothing: its unused code costs 0.4–0.6 MB (52449222579).
- The terminal daemon and the desktop's own main process have nothing to gain either.

## Cost: the first use of a late file is slower

Run 52475831655, 8 jobs on x64 and arm64, difference to main without `onDemandWrapping` (lowest and highest job). It was read after the decision and supports it.

|                                         | main   | split                              |
| --------------------------------------- | ------ | ---------------------------------- |
| First chat after a start                | 488 ms | +96 ms (+54 to +165)               |
| First `orchestration.workerList`        | 132 ms | +34 ms (+11 to +60)                |
| First `mcpServers.list`                 | 16 ms  | +17 ms (+13 to +21)                |
| First `speech.models.list`              | 4 ms   | +14 ms (+3 to +30)                 |
| Other first calls, a project, terminals |        | within about 2 ms, or in the noise |

- The option doesn't remove it: +77 ms for the first chat. It comes once per server start; a second call costs up to 2 ms more.
- Loading the client file in the background after a client connects was not tried.
- Start with a saved compile cache: 18 ms faster (−52 to +10), but 36 ms more processor time. The first start without one: 0.43 s faster (0.24 to 0.70).
- Memory without a client in this run: 40 MB less (29 to 64), with #88510 on top of the version with the option 65 MB (56 to 89).

## Settled, for anybody who takes it up again

- **`onDemandWrapping`** (rolldown, experimental): not needed. It starts about 60 ms faster, but moves one more module in the load order.
- **Load order** without it is main's, except inside zod, where 75 unused files are dropped.
- **Changing the bundler alone:** same packed files, licence texts kept, no source maps before or after. It starts about 60 ms slower with a saved compile cache.
- **Tests:** the server tests pass on Linux, macOS and Windows (52472373844), the packed-server smoke test on 8 containers (52475948352). That smoke test also fails when a server without clients loads a late file.
- **Replacing files under a running server:** replacing or deleting is harmless, overwriting in place gives a clear error. Windows refuses to rename a held file or its folder; no update path was found that does that to a running server.
- **#88510** on top of it saves 20 MB more while a desktop is connected and little has happened, then nothing clear.

## Not done

A longer idle watch (the one tried covers 16 minutes, because the server then stopped itself; it loaded no late file), WSL, and an update of `orca serve`.
