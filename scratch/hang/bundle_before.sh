#!/bin/bash
# Usage: bundle_before.sh <out dir>. The same scripts around the desktop code before the fix. Swaps src for that commit's.
# One command per line: a failure inside an && list does not end a script.
set -euo pipefail
before="$(cat scratch/hang/BEFORE)"
git fetch -q --depth 1 origin "$before"
git rm -rq --cached src
rm -rf src
git checkout -q "$before" -- src
node config/scripts/workspace-package-build/build-workspace-packages.mjs
mkdir -p "$1/before"
bash scratch/hang/bundle.sh "$1/before"
for name in driver desktop switch; do
  test -s "$1/$name.cjs"
  test -s "$1/before/$name.cjs"
done
grep -q 'running the Node server' "$1/before/desktop.cjs"
grep -q startOwedOrcad "$1/desktop.cjs"
if grep -q startOwedOrcad "$1/before/desktop.cjs"; then
  echo 'the fix is in the bundle before it'
  exit 1
fi
sha256sum "$1"/*.cjs "$1"/before/*.cjs
