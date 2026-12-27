#!/bin/bash
# LAB ONLY: slots.sh <lab dir> <study 2 lab dir>; reads $PACKS/{node,bun}/*.tar.gz
set -euo pipefail; L=$1; H=$(cd "$(dirname "$0")" && pwd); mkdir -p "$L/slots"
mv "$2/slots/bunkw" "$L/slots/old"
for k in node bun; do rm -rf "$L/x/$k"; mkdir -p "$L/x/$k"; tar xzf "$PACKS/$k"/*.tar.gz -C "$L/x/$k" --strip-components=1; done
nv=$(cat "$L/x/node/orcad/.version"); bv=$(cat "$L/x/bun/orcad/.version"); d=$L/slots/new; mkdir "$d"; echo "new: bun $bv node $nv"
cp -a "$L/x/bun/orcad" "$d/orcad-$bv"; cp -a "$L/x/node/orcad" "$d/orcad-$nv"; cp -a "$L/x/node/runtimes" "$d/runtimes"; test -x "$d/orcad-$bv/orcad"
echo "{\"schemaVersion\":1,\"pairs\":[{\"bun\":\"$bv\",\"node\":\"$nv\",\"bunRuntime\":\"1.5.0\"}],\"crashes\":[],\"failed\":null}" > "$d/orcad-runtime-fallback.json"
rm -rf "$L/x"; echo "old: $(cat "$L/slots/old/orcad-runtime-fallback.json")"
node_modules/.bin/esbuild "$H/client-entry.ts" --bundle --platform=node --format=cjs --outfile="$L/client.cjs" --log-level=error
cp "$H"/perf.mjs "$H"/dialog.sh "$L/"; node "$H/agent-text.mjs" "$L"
