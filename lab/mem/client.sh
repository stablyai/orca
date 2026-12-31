#!/bin/bash
# client.sh <tree> <name>: the app's client of that tree as /tmp-independent bundle lab/mem/app-<name>.cjs. MODULES_TREE as for lab/flood/build.mjs.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p "build-$2"; cp ../flood/build.mjs "build-$2/"
{ sed '/^import net from/,$d' ../flood/app.ts; cat tail.ts; } > "build-$2/app.ts"
echo 'export {}' > "build-$2/srv.ts"
(cd "build-$2" && ln -sfn "$MODULES_TREE/node_modules" node_modules && node build.mjs "$1" "$2")
cp "build-$2/app-$2.cjs" "app-$2.cjs"
grep -q 'no pairing offer' "app-$2.cjs"
