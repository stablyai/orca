# Orca terminal daemon: what Quibo gets for free (Q-070)

Audit of `src/main/daemon/` against the persistence ideas in Haive's `deskd` design (ideas only).
Findings come from reading the code; nothing here was verified by running a daemon.
Paths are relative to `src/main/daemon/` unless they start with `src/`.

## How it persists

- The daemon is a detached process that owns the PTYs (`launch/daemon-launched-child-spawn.ts`). A normal app quit only disconnects (`src/main/core-desktop/desktop-core-shutdown.ts`), unless the "Keep terminals alive on quit" setting (default on) is off; that and a dev-parent shutdown stop it.
- Each session has a server-side headless emulator (`terminal-host/`). The live window keeps 1000 rows (`sessions/daemon-session-scrollback-window.ts`).
- Deeper scrollback is on disk (`history/`): a checkpoint plus incremental log per session, scheduled by the main process (`providers/checkpointing/daemon-pty-checkpoint-scheduler.ts`), not by the daemon itself.
- A `meta.json` with no `endedAt` marks an unclean end and enables cold restore (`history/storage/history-manager.ts`, `history/restoration/`).
- `createOrAttach` is one serialized call per session ID: attach if alive, else spawn, optionally seeding scrollback from history (`terminal-host/terminal-host.ts`).

## Behaviors already covered

| Behavior (deskd idea)                                  | Orca daemon                                                                                                                                                                                            |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PTYs survive closing the window or app                 | Yes: detached daemon, disconnect on quit                                                                                                                                                               |
| Server-side screen state, repaint on reattach          | Yes: headless emulator snapshot (`getSnapshot`, `createOrAttach`)                                                                                                                                      |
| Screen persisted to disk (deskd deliberately does not) | Yes: checkpoints and cold restore after a daemon or machine death                                                                                                                                      |
| Upgrade without killing shells (deskd fd handoff)      | Partly: live handover between daemon generations (`launch/daemon-live-handover.ts`), only for Rust-backed PTYs, with gates that keep the old daemon on failure (`launch/daemon-live-handover-gate.ts`) |
| Detach leaves the program running                      | Yes: `detach`                                                                                                                                                                                          |
| List live sessions with cwd, pid, size                 | Yes: `listSessions`                                                                                                                                                                                    |
| Agent identity and state                               | Partly: foreground process, shell state and agent session owners in `listSessions`                                                                                                                     |
| One daemon per endpoint, safe replacement              | Yes: see `AGENTS.md` and `daemon-endpoint-ownership.ts`                                                                                                                                                |

Cold restore recovers the screen and scrollback, not the process. A program that died with the daemon must be restarted.

## Gaps for Quibo

| Gap                                         | Detail                                                                                                                                                                                                                                                                                                                               | Task         |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------ |
| No stable name per session                  | IDs are `<worktreeId><separator><8 hex>` or a UUID (`sessions/pty-session-id.ts`). `SessionInfo` has no agent or ticket name.                                                                                                                                                                                                        | Q-071        |
| No session age                              | `listSessions` reports `createdAt: 0` (`terminal-host/terminal-host-session-listing.ts`). Quibo must record its own timestamps.                                                                                                                                                                                                      | Q-071, Q-076 |
| Reattach is per tab, not per agent          | The renderer reattaches through the `ptyId` saved with each tab (`src/shared/workspace-session/`). Nothing reattaches a session by ticket. Quit and relaunch of tab-backed sessions is covered by `tests/e2e/golden-journeys/golden-quit-relaunch-terminal.spec.ts`; reattach by ticket has no caller until sessions are registered. | open         |
| Orphan cleanup knows no tickets             | `reconcileOnStartup` kills sessions whose ID has no known worktree prefix (`providers/adapter/daemon-pty-process-inspection.ts`); no caller outside the daemon providers was found. A reaper needs ticket state.                                                                                                                     | Q-076        |
| No event stream or blocking wait for agents | Clients get PTY data events and poll `listSessions`; there is no "wait until agent is blocked/done" request (`protocol/daemon-rpc-contract.ts`).                                                                                                                                                                                     | later        |

## Rules for Quibo code

- Store the Orca session ID as an opaque string. Never mint or rename daemon IDs outside `sessions/pty-session-id.ts`; an ID without a worktree prefix counts as an orphan during reconcile.
- Treat the registry as a hint and `listSessions` as the truth: an entry can outlive its session.
- Reuse `createOrAttach` and `history/` for reattach and replay (Q-072). Do not build a second scrollback store.
- "Cannot tell whether it is alive" never means dead (`AGENTS.md`).
- The protocol is versioned (`protocol/daemon-protocol-version.ts`); changing the daemon wire format is a much larger change than a Quibo feature should need.
