# `orca-terminal-host`

Thin native Rust PTY bridge for Orca. It is spawned as a child of the TypeScript session daemon and exchanges binary frames over `stdin`/`stdout`. It owns live PTY handles and nothing else: session identity, scrollback, replay, and shell launch configuration stay in the daemon.

## What It Does

- **PTY lifecycle**: opens a PTY per session, spawns the requested program and arguments in the requested cwd/env, and streams raw output bytes to the daemon.
- **Process control**: `resize`, `signal`, `kill`, `pause`/`resume` (stops reading to apply backpressure), `dispose`, and `inspect` (foreground pgid, foreground process name, child liveness, job PIDs).
- **Exit reporting**: emits one `exit` event with the child's exit code and optional signal after the reader drains, and `inputClosed` when input can no longer be delivered (closed writer, queue overflow, or write failure).
- **Bounded writes**: a per-session 16 MiB write queue drained on its own thread; Unix masters are `O_NONBLOCK`, so a `Ctrl-S`/XOFF or `SIGSTOP`ped child cannot wedge the bridge.
- **Allocator hygiene**: on macOS, releases allocator pages after a session exits.

## Ownership Contract

The Node daemon is the session owner: pty IDs, VT state, scrollback, attach/replay, shell integration, and the wire protocol. This crate must remain a dumb bridge:

- **No VT emulation and no screen snapshots.** Reattach and cold restore are the daemon's job.
- **No domain concepts.** No worktrees, tabs, agents, or launch notes.
- **No sockets, authentication, or live handover.** The bridge is a direct child process; when the daemon exits, its PTYs exit with it.

`src/main/daemon/protocol/daemon-protocol-bump.test.ts` guards this in CI with a fixed list of forbidden domain tokens and an `alacritty_terminal` dependency check.

## Wire Protocol (`pty-bridge-v1`)

Every frame is `[u32 BE payload_len][u8 kind][payload]`, with a 16 MiB payload cap. JSON payloads are camelCase.

| Kind                      | Direction     | Payload                                                |
| ------------------------- | ------------- | ------------------------------------------------------ |
| `0x01` `CMD_JSON`         | daemon → host | Command envelope: `{ "id": <u64>, "op": "<command>" }` |
| `0x02` `CMD_WRITE`        | daemon → host | `[u32 BE pty_id][raw bytes]`                           |
| `0x03` `CMD_FENCED_WRITE` | daemon → host | `[u32 BE pty_id][i32 BE expected_fg_pgid][raw bytes]`  |
| `0x81` `EVT_JSON`         | host → daemon | Command replies and host events                        |
| `0x82` `EVT_DATA`         | host → daemon | `[u32 BE pty_id][i32 BE fg_pgid][raw bytes]`           |

Commands: `ping`, `spawn`, `resize`, `pause`, `resume`, `clear`, `signal`, `kill`, `terminateJob`, `listJobPids`, `inspect`, `dispose`, `shutdown`. `clear` is a Windows ConPTY redraw nudge and a no-op on Unix.

Events: `exit` (`ptyId`, `exitCode`, `signal`) and `inputClosed` (`ptyId`, `reason`).

The framing lives in `src/wire.rs` and `src/main/pty/rust-pty-host/rust-pty-wire.ts`; command and event payloads are declared in `src/main.rs` (`CommandOp`) and `src/pty_session.rs` (`SpawnRequest`, `HostEvent`). Treat those as the source of truth rather than this table.

## Platform Behavior

- **Unix**: `portable-pty` masters with `IUTF8` enabled and the logical symlinked `PWD` preserved. On dispose, sends `SIGHUP` and escalates to `SIGKILL` after 300 ms for survivors. Foreground pgid and process inspection are best-effort.
- **Windows**: direct ConPTY via `CreatePseudoConsole` with `dwFlags = 0` (avoids `PSEUDOCONSOLE_INHERIT_CURSOR` hangs and `conpty.dll` search-order hijacking). Children are created suspended, assigned to a kill-on-close Job Object, then resumed; `PATHEXT` is sanitized without panicking, and `activeProcessLimit` maps to the Job Object limit.

## Rollout

- Desktop and Node-based servers use `node-pty` by default. Set `ORCA_USE_RUST_PTY_HOST=1` to opt in.
- Standalone Bun `orcad` always uses this bridge because it ships without `node-pty`; a missing or failed binary is a hard error there.
- Binary discovery checks `ORCA_TERMINAL_HOST_BIN` (absolute paths only), packaged resource paths, then dev builds.
- On Linux, dev builds are probed in `.build/<platform>-<arch>-glibc`, `-musl`, then plain `<platform>-<arch>` order. The build command above writes the plain variant, so remove stale variants or set `ORCA_TERMINAL_HOST_BIN` to run a fresh binary.
- If the host cannot start, the daemon falls back to `node-pty` (except under standalone Bun).

## Build & Test

```bash
# Clippy + unit and integration tests (same as the rust-native CI job)
cargo clippy --manifest-path native/orca-terminal-host/Cargo.toml --all-targets --locked -- -D warnings
cargo test --manifest-path native/orca-terminal-host/Cargo.toml --locked

# Repo wrappers
pnpm lint:rust
pnpm test:rust

# Release binary for Orca
node config/scripts/native-build/build-orca-terminal-host.mjs
```

`.github/workflows/rust-native.yml` runs clippy with `-D warnings` and the test suite for every crate under `native/`.
