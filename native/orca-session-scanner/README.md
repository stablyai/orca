# Native session scanner

Set `ORCA_USE_RUST_SCANNER=1` to select the native scanner on a supported macOS or Linux desktop. Node remains the default and handles Windows, WSL, remote hosts and unsupported source roots.

The native scanner covers local Claude Code, Codex, Gemini, Pi, OMP, Antigravity, OpenCode 2 and the local Orca journal. It uses the existing scanner protocol and shares the SQLite search index format with Node. When it meets a source it cannot read, such as OpenCode 1 database sessions, it asks the parent to switch to Node until restart.

## Verify parity

Build the production Node entry and the Rust binary from the repository root.

```sh
ORCA_BACKGROUND_LAUNCH=1 ORCA_ELECTRON_VITE_TARGET=main pnpm build:electron-vite --config config/electron-vite-target.config.cts
(cd native/orca-session-scanner && cargo build --release --locked) # run inside the crate so .cargo/config.toml applies
node native/orca-session-scanner/scanner-service-parity.mjs \
  node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
  native/orca-session-scanner/target/release/orca-session-scanner
```

Run again with `ORCA_SCANNER_BULK_FIXTURE=1` for the 501-transcript scan. Use `ORCA_SCANNER_INDEXED_FIXTURE=1` for indexed search. Use `ORCA_SCANNER_PROVIDER_FIXTURE=1` for mixed-provider coverage and combine it with the indexed flag for mixed-provider search.

The synthetic comparison covers responses to all eight scanner requests and invalidation. Indexed runs also verify that each implementation can search the other’s index. Progress timing and scan timestamps vary by process.
