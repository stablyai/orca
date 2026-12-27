#!/bin/bash
# LAB ONLY: lay the packed servers out as they sit on a host. usage: slots.sh <lab dir>; reads $PACKS/{node,bun,bunkw}/*.tar.gz
set -euo pipefail; L=$1; H=$(cd "$(dirname "$0")" && pwd)
for k in node bun bunkw; do rm -rf "$L/x/$k"; mkdir -p "$L/x/$k"; tar xzf "$PACKS/$k"/*.tar.gz -C "$L/x/$k" --strip-components=1; done
nv=$(cat "$L/x/node/orcad/.version")
for k in bun bunkw; do
  d=$L/slots/$k; rm -rf "$d"; mkdir -p "$d"; bv=$(cat "$L/x/$k/orcad/.version"); echo "$k: bun $bv node $nv"
  cp -a "$L/x/$k/orcad" "$d/orcad-$bv"; cp -a "$L/x/node/orcad" "$d/orcad-$nv"; cp -a "$L/x/node/runtimes" "$d/runtimes"; test -x "$d/orcad-$bv/orcad"
  echo "{\"schemaVersion\":1,\"pairs\":[{\"bun\":\"$bv\",\"node\":\"$nv\",\"bunRuntime\":\"1.5.0\"}],\"crashes\":[],\"failed\":null}" > "$d/orcad-runtime-fallback.json"
done
rm -rf "$L/x"
node_modules/.bin/esbuild "$H/client-entry.ts" --bundle --platform=node --format=cjs --outfile="$L/client.cjs" --log-level=error
cp "$H"/perf.mjs "$H"/dialog.sh "$L/"; node "$H/agent-text.mjs" "$L"
