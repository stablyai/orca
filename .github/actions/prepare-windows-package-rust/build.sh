#!/usr/bin/env bash
set -euo pipefail

# Build the hook before tests so they share one binary.
node config/scripts/native-build/windows/build-windows-agent-hook.mjs
if [[ "${1:-false}" != true ]]; then
  (
    cd native
    ORCA_HOOK_BUILD_VERSION=0.0.0 CARGO_INCREMENTAL=0 CARGO_PROFILE_TEST_DEBUG=0 \
      cargo test --locked --manifest-path windows-agent-hook/Cargo.toml
  )
fi
node config/scripts/native-build/windows/build-windows-cli-launcher.mjs
node config/scripts/native-build/build-orca-terminal-host.mjs
