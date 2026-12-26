#!/bin/bash
# LAB ONLY: lay the builds out as they sit on a host. usage: slots.sh <x64|arm64> <lab dir>
set -euo pipefail; L=$2; H=$(dirname "$0"); rm -rf "$L/x"; mkdir -p "$L/x"
tar xzf "out/orca-server/orca-server-linux-$1.tar.gz" -C "$L/x" --strip-components=1; nv=$(cat "$L/x/orcad/.version")
for k in bun bunkw; do d=$L/slots/$k; rm -rf "$d"; mkdir -p "$d"; bv=$(cat "out/orcad-$k/.version"); echo "$k: bun $bv node $nv"
 cp -a "out/orcad-$k" "$d/orcad-$bv"; cp -a "$L/x/orcad" "$d/orcad-$nv"; cp -a "$L/x/runtimes" "$d/runtimes"
 echo "{\"schemaVersion\":1,\"pairs\":[{\"bun\":\"$bv\",\"node\":\"$nv\",\"bunRuntime\":\"1.5.0\"}],\"crashes\":[],\"failed\":null}" > "$d/orcad-runtime-fallback.json"; done
rm -rf "$L/x"; node_modules/.bin/esbuild "$H/client-entry.ts" --bundle --platform=node --format=cjs --outfile="$L/client.cjs" --log-level=error; cp "$H"/*.mjs "$L/"; node "$H/agent-text.mjs" "$L/agent.txt"
