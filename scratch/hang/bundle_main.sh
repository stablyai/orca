#!/bin/bash
# Usage: bundle_main.sh <out dir>. The same scripts around the desktop code of main, without the fix. Swaps src for main's.
# One command per line: a failure inside an && list does not end a script.
set -euo pipefail
main="$(cat scratch/hang/MAIN)"
git fetch -q --depth 1 origin "$main"
git rm -rq --cached src
rm -rf src
git checkout -q "$main" -- src
# The built workspace packages lay in src too.
node config/scripts/workspace-package-build/build-workspace-packages.mjs
mkdir -p "$1/main"
bash scratch/hang/bundle.sh "$1/main"
for name in driver desktop switch; do
  test -s "$1/$name.cjs"
  test -s "$1/main/$name.cjs"
done
grep -q 'installing them again' "$1/main/desktop.cjs"
grep -q startFence "$1/desktop.cjs"
if grep -q startFence "$1/main/desktop.cjs"; then
  echo 'the fix is in the bundle of main'
  exit 1
fi
sha256sum "$1"/*.cjs "$1"/main/*.cjs
