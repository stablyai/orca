#!/usr/bin/env bash
# LAB ONLY. bash build.sh BASE OUT: main and the fix, each twice, from one checkout.
set -euo pipefail
W=$(pwd); BASE=$1 OUT=$2
git checkout -q "$BASE" -- src/main
for o in main main2; do node lab/tb/build.cjs "$W" "$OUT/$o"; done
PROTO=78 node lab/tb/build.cjs "$W" "$OUT/mainp"
git checkout -q HEAD -- src/main
for o in fix fix2; do node lab/tb/build.cjs "$W" "$OUT/$o"; done
PROTO=78 node lab/tb/build.cjs "$W" "$OUT/fixp"
for o in main fix; do echo "$o $(grep -c 'handover-taken-back' "$OUT/$o/app/daemon-entry.js") $(sha256sum "$OUT/$o/app/daemon-entry.js")"; done
