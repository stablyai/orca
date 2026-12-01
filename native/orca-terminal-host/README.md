# `orca-terminal-host`

Standalone native Rust PTY daemon that hosts Orca's persistent terminal sessions out-of-process so live shells survive app restarts, reloads, and upgrades.

## What It Does

- **Persistent PTY hosting**: Spawns and manages interactive shells across macOS, Linux, and Windows (ConPTY + WSL), keeping them alive independently of the Electron app.
- **Headless VT emulation**: Maintains an in-memory terminal emulator per session (`src/emulator.rs`) to produce exact ANSI/scrollback snapshots on reattach, cold restore, and `takePendingOutput` checkpoints.
- **Wire protocol**: Speaks Orca's authenticated local IPC protocol (`src/protocol.rs`, `src/server.rs`) over `0o600` Unix domain sockets (macOS/Linux) or Windows named pipes (`src/endpoint.rs`), with `binary-v1` stream framing (`src/framing.rs`) and bounded per-client backpressure queues.
- **Zero-interruption live PTY handover (Unix)**: Transfers live PTY master file descriptors and VT state between daemons (`Node -> Rust` or `Rust -> Rust`) over `SCM_RIGHTS` (`src/handover.rs`) using atomic staging + endpoint rebinding so running shells and PIDs stay intact across upgrades.
- **Long-uptime hardening**: Non-blocking (`O_NONBLOCK`) Unix PTY writes with 2s `POLLOUT` stall timeouts (prevents `Ctrl-S`/XOFF or `SIGSTOP`ped children from wedging the control socket), bounded history-seed transfer TTL eviction, and macOS `malloc_zone_pressure_relief` after session exit.

## Rollout & Controls

- **Opt-in on every platform** (`ORCA_USE_RUST_DAEMON=1`): the macOS/Linux default stays on the Node daemon until the Rust host gains provider relay / tool relay front capability parity (STA-20829) and launchd / AppImage-extraction / systemd-scope launch parity (STA-20832).
- On Windows, opting in also relocates the binary outside `$INSTDIR` (`rust-daemon-host/<hash>`) so NSIS updates do not terminate live terminals.
- Launch/handover/fallback outcomes emit low-cardinality telemetry (`rust_native_daemon_launch`).

## Build & Test

```bash
# Clippy + unit, fuzz, and integration tests
cargo clippy --manifest-path native/orca-terminal-host/Cargo.toml --all-targets --locked -- -D warnings
cargo test --manifest-path native/orca-terminal-host/Cargo.toml --locked

# Build release binary for Orca
node config/scripts/native-build/build-orca-terminal-host.mjs
```
