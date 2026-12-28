#!/bin/bash
# LAB ONLY: both servers as they sit on a host. usage: slots.sh <x64|arm64> <lab dir with tpl1 and rel1>
set -euo pipefail; L=$2; H=$(dirname "$0"); T=darwin-$1; d=$L/slots/bun; rm -rf "$L/slots" "$L/x"; mkdir -p "$d" "$L/x"
node config/scripts/orcad-distribution/server-artifact/pack-orcad-server-artifact.mjs --template "$L/tpl1" --target "$T" --expected-runtime node --out-dir "$L/nodepack"
tar xzf "$L/nodepack/orca-server-$T.tar.gz" -C "$L/x" --strip-components=1; nv=$(cat "$L/x/orcad/.version"); mv "$L/x/orcad" "$d/orcad-$nv"; mv "$L/x/runtimes" "$d/runtimes"
mkdir "$L/y"; zstd -dc "$L/rel1/orca-server-bun-$T.tar.zst" | tar xf - -C "$L/y" --strip-components=1; bv=$(cat "$L/y/orcad/.version"); mv "$L/y/orcad" "$d/orcad-$bv"; echo "bun $bv node $nv"
echo "{\"schemaVersion\":1,\"pairs\":[{\"bun\":\"$bv\",\"node\":\"$nv\",\"bunRuntime\":\"1.5.0\"}],\"crashes\":[],\"failed\":null}" > "$d/orcad-runtime-fallback.json"
rm -rf "$L/x" "$L/y"; node_modules/.bin/esbuild "$H/client-entry.ts" --bundle --platform=node --format=cjs --outfile="$L/client.cjs" --log-level=error; cp "$H"/perf.mjs "$L/"; node "$H/agent-text.mjs" "$L/agent.txt"; clang -O2 -o "$L/usage" "$H/usage.c"
