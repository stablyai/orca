# `orca-sidecar`

Standalone native Rust filesystem watcher sidecar (`orca-sidecar watch`) that streams coalesced, filtered file-change events to Orca over newline-delimited JSON on `stdin`/`stdout`.

## What It Does

- **Cross-platform native watching**:
  - **macOS**: FSEvents via `notify`, with O(1) FIFO ring caching (`SeenCreatedCache`) to suppress sticky `kFSEventStreamEventFlagItemCreated` flags across edits and prevent spurious re-crawls.
  - **Linux**: Direct `inotify` (`src/linux_inotify.rs`) with `poll(2)` + `eventfd` wakeup, recursive directory registration, and deferred watch recovery after queue overflow.
  - **Windows**: `ReadDirectoryChangesW` via `notify`, releasing directory handles cleanly on unsubscribe.
- **Path filtering & shallow `.git` mode (`src/filter.rs`)**: Filters ignored directory names, paths, and regexes purely on path strings (no `stat()` on excluded trees or macOS TCC-protected directories). Supports `mode: "shallow"` with `include` allowlists (e.g. `HEAD`, `index`, `logs/HEAD`, `refs/heads/main`) that automatically watch dynamically created ancestor directories and synthesize files written in the `mkdir`-to-`watch` race window.
- **Coalescing & bounded backpressure (`src/watcher.rs`, `src/protocol.rs`)**: Coalesces rapid edits over a 50ms window (5ms for a small change after a quiet spell, only for hosts that send `hostBatchMs`, and never while Git holds `index.lock` in the watched folder or a repository nested in it, or, on macOS, in a linked worktree) with non-starving flush deadlines, collapses bursts into `overflow` signals when queue caps are hit, drains stale queued events on overflow, and always prioritizes control replies over event batches.
- **Delivery health canary (`src/canary.rs`)**: Periodically probes OS watcher event delivery and emits `delivery-health` (`healthy` / `stalled` / `unknown`) so Orca can detect and recover from wedged OS watcher streams.

## Build & Test

```bash
# Clippy + unit, fuzz, and integration tests
cargo clippy --manifest-path native/orca-sidecar/Cargo.toml --all-targets --locked -- -D warnings
cargo test --manifest-path native/orca-sidecar/Cargo.toml --locked

# Build release binary for Orca
node config/scripts/native-build/build-orca-sidecar.mjs
```
