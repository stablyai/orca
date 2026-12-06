# `orca-terminal-host`

Thin native Rust PTY host for Orca. It owns live OS PTY handles, child process I/O, and process-tree inspection — and nothing else. Session identity, VT emulation, scrollback/snapshots, shell launch planning, and the daemon client protocol stay in the TypeScript `DaemonServer`.

## Transport Modes

`orca-terminal-host` runs in one of two modes over the same `pty-bridge-v1` framed protocol:

1. **Detached server mode (`--listen <endpoint> --token-file <path> [--pid-file <path>] [--idle-timeout-ms <ms>]`)** — default for out-of-process `DaemonServer` instances (`src/main/daemon/daemon-entry.ts`):
   - Listens on a private `0o600` Unix domain socket (`pty-host-v1.sock`, peer UID verified via `getpeereid` / `SO_PEERCRED`) on macOS/Linux, or an owner-only SID-DACL overlapped Named Pipe (`\\.\pipe\orca-pty-host-v1-<hash>`) on Windows, with constant-time bearer-token authentication loaded from a `0o600` token file.
   - Keeps PTY master FDs / ConPTY handles and child `waitpid` / Win32 Job Object ownership alive across JS daemon upgrades.
   - Supports live daemon handover (Protocol v69+): `prepareHandover` freezes streaming at an exact causal barrier and buffers output/exits (up to 4 MiB/PTY, never dropping `exit`/`inputClosed`), the replacement daemon connects with `hello { claimController: true, startBuffered: true }` to atomically evict the old controller, adopts existing PTYs, and calls `resumeStream` to drain buffered events with zero loss.
   - Retires cleanly via `shutdownIfIdle` or its idle reaper (default 15 s after the last PTY exits and all exit events are delivered).
2. **Stdio bridge mode (`--pty-bridge`, or no arguments)** — used by embedded/in-process callers and tests:
   - Spawned as a direct child process exchanging frames over `stdin`/`stdout`; PTYs exit when the parent closes stdio.

## What It Does

- **PTY lifecycle**: opens a PTY per session, spawns the already-prepared `(program, args, cwd, env)` from the daemon's `createPtyShellLaunchPlan`, and streams raw output bytes back to the controller.
- **Process control**: `resize`, `signal`, `kill`, `pause`/`resume` (backpressure by pausing the reader), `clear` (Windows ConPTY redraw nudge; no-op on Unix), `dispose`, `inspect` (foreground pgid, foreground process name, child liveness), and Windows Job Object controls (`assignHostJob`, `terminateJob`, `listJobPids`).
- **Exit reporting**: emits one `exit` event (`ptyId`, `exitCode`, optional `signal`) after the output reader drains, and `inputClosed` when writes can no longer be delivered (closed writer, queue overflow, or write error).
- **Bounded writes & allocator hygiene**: per-session 16 MiB write queue drained on a dedicated writer thread; Unix masters are `O_NONBLOCK` with stalled-write bounds so `Ctrl-S`/XOFF or `SIGSTOP`ped children cannot wedge the host; releases allocator pages on macOS after session exit.

## Ownership Contract

The TypeScript daemon (`src/main/daemon/`) is the sole session owner: session IDs, shell launch prep (`createPtyShellLaunchPlan`, login flags, shell-ready wrappers, fallbacks), headless VT state, scrollback snapshots, attach/replay, and handover orchestration (`src/main/daemon/launch/daemon-live-handover.ts`). This crate must stay a thin PTY host:

- **No VT emulation and no screen snapshots.**
- **No domain concepts** (no worktrees, tabs, agents, or launch notes).
- **No `SCM_RIGHTS` FD passing.** Detached controller claim (`src/server.rs`) keeps PTY handles in place across macOS, Linux, and Windows.

`src/main/daemon/protocol/daemon-protocol-bump.test.ts` guards this boundary in CI with forbidden-token and `alacritty_terminal` dependency checks.

## Wire Protocol (`pty-bridge-v1`)

Every frame is `[u32 BE payload_len][u8 kind][payload]`, capped at 16 MiB. JSON payloads are camelCase.

| Kind                      | Direction     | Payload                                                |
| ------------------------- | ------------- | ------------------------------------------------------ |
| `0x01` `CMD_JSON`         | daemon → host | Command envelope: `{ "id": <u64>, "op": "<command>" }` |
| `0x02` `CMD_WRITE`        | daemon → host | `[u32 BE pty_id][raw bytes]`                           |
| `0x03` `CMD_FENCED_WRITE` | daemon → host | `[u32 BE pty_id][i32 BE expected_fg_pgid][raw bytes]`  |
| `0x81` `EVT_JSON`         | host → daemon | Command replies and host events                        |
| `0x82` `EVT_DATA`         | host → daemon | `[u32 BE pty_id][i32 BE fg_pgid][raw bytes]`           |

Commands and events are declared in `src/wire.rs`, `src/main.rs` (`CommandOp`), `src/pty_session.rs` (`SpawnRequest`, `HostEvent`), `src/server.rs` (detached auth/handover control), and `src/main/pty/rust-pty-host/rust-pty-wire.ts`. Treat those files as the source of truth rather than duplicating payload schemas here.

## Platform Behavior

- **Unix (`src/unix_pty.rs`)**: `portable-pty` masters with `IUTF8` enabled and logical symlinked `PWD` preserved. On dispose, sends `SIGHUP` and escalates to `SIGKILL` after 300 ms for survivors. Foreground pgid and process inspection (`src/process_inspect.rs`) are best-effort.
- **Windows (`src/windows_conpty.rs`)**: direct ConPTY via `CreatePseudoConsole` with `dwFlags = 0` (avoids `PSEUDOCONSOLE_INHERIT_CURSOR` hangs and `conpty.dll` search-order hijacking). Children start suspended, are assigned to a kill-on-close Job Object, then resume; `PATHEXT` is sanitized without panicking, and `activeProcessLimit` maps to the Job Object limit.

## Rollout & Controls

- Desktop Orca and Node-based servers use `node-pty` by default. Opt in via **Settings → Experimental → Rust terminal host** (`experimentalRustTerminalHost`) or `ORCA_USE_RUST_PTY_HOST=1`.
- Standalone Bun `orcad` always uses `orca-terminal-host` because it ships without `node-pty`; a missing or failed binary is a hard error there.
- Binary discovery (`src/main/pty/rust-pty-host/rust-pty-binary-path.ts`) checks `ORCA_TERMINAL_HOST_BIN` (absolute paths only), packaged resource paths (including macOS staged `Orca Agents.app` and Windows relocated daemon host directories), then local `.build/` outputs.
- On Linux, dev builds are probed in `.build/<platform>-<arch>-glibc`, `-musl`, then `<platform>-<arch>` order. `build-orca-terminal-host.mjs` writes the plain variant, so remove stale suffixed variants or set `ORCA_TERMINAL_HOST_BIN` when testing a local build.
- Outside standalone Bun, if the Rust host cannot start, the daemon falls back to `node-pty`.

## Build & Test

```bash
# Clippy + unit and integration tests (matches the rust-native CI job)
cargo clippy --manifest-path native/orca-terminal-host/Cargo.toml --all-targets --locked -- -D warnings
cargo test --manifest-path native/orca-terminal-host/Cargo.toml --locked

# Repo wrappers
pnpm lint:rust
pnpm test:rust

# Release binary for Orca
node config/scripts/native-build/build-orca-terminal-host.mjs
```

`.github/workflows/rust-native.yml` runs clippy with `-D warnings` and the test suite for every crate under `native/`.
