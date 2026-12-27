#!/bin/bash
# LAB ONLY: hosts.sh <out dir>. Builds the four terminal hosts with the publish workflow's own script and settings.
set -euo pipefail; O=$1; H=$(cd "$(dirname "$0")" && pwd); S=native/orca-terminal-host/src; BIN=native/orca-terminal-host/.build/linux-$(node -p process.arch)/orca-terminal-host
one() { # one <name> <patch>...
  local n=$1 p; shift; git checkout -q HEAD -- native; for p in "$@"; do git apply "$H/$p.patch"; done
  rm -f "$BIN"; node config/scripts/native-build/build-orca-terminal-host.mjs --glibc-floor=server
  mkdir -p "$O/$n"; cp "$BIN" "$O/$n/"; echo "$n: source $(cat $S/*.rs | sha256sum | cut -c1-12) program $(sha256sum < "$BIN" | cut -c1-12) $(stat -c %s "$BIN") bytes, reads gathered: $(grep -c READ_BATCH_BYTES $S/pty_session.rs || true), writer lock: $(grep -c data_writers $S/server.rs || true)"; }
one B no-gather; one C no-writer-lock; one D no-gather no-writer-lock; one A
git diff --exit-code HEAD -- native
[ "$(sha256sum "$O"/?/orca-terminal-host | cut -d' ' -f1 | sort -u | wc -l)" = 4 ] && echo "FOUR DIFFERENT PROGRAMS"
