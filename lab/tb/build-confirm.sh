#!/usr/bin/env bash
# LAB ONLY. bash build-confirm.sh MAIN FIX RELEASED OUT: each built from its own commit's source.
set -euo pipefail
OUT=$4
for s in "main $1" "fix $2" "released $3"; do
  read -r name commit <<<"$s"
  mkdir -p "$OUT/src-$name"
  git archive "$commit" src config/tsconfig.node.json $(git ls-tree --name-only "$commit" | grep -E '^(package|tsconfig.*)\.json$') resources | tar -x -C "$OUT/src-$name"
done
b() { node lab/tb/build.cjs "$OUT/src-$1" "$OUT/$2"; }
b main main; b main main2; PROTO=87 b main mainp
b fix fix; b fix fix2; PROTO=87 b fix fixp
OLD_ONLY=1 b released released
for o in main fix released; do echo "$o protocol $(grep -oE '[^_]PROTOCOL_VERSION = [0-9]+' "$OUT/$o/app/daemon-entry.js" | head -1) taken-back $(grep -c 'handover-taken-back' "$OUT/$o/app/daemon-entry.js") $(sha256sum < "$OUT/$o/app/daemon-entry.js")"; done
