#!/bin/bash
# LAB ONLY: lay the builds out as they sit on a host. usage: slots.sh <lab dir>
set -euo pipefail; L=$1; mkdir -p "$L/x"
tar xzf out/orca-server/orca-server-linux-arm64.tar.gz -C "$L/x" --strip-components=1
nv=$(cat "$L/x/orcad/.version")
for k in ${KS:-aot}; do d=$L/slots/$k; mkdir -p "$d"; bv=$(cat out/orcad-$k/.version); cp -a "out/orcad-$k" "$d/orcad-$bv"; cp -a "$L/x/orcad" "$d/orcad-$nv"; cp -a "$L/x/runtimes" "$d/runtimes"
 echo "{\"schemaVersion\":1,\"pairs\":[{\"bun\":\"$bv\",\"node\":\"$nv\",\"bunRuntime\":\"$(bun --version)\"}],\"crashes\":[],\"failed\":null}" > "$d/orcad-runtime-fallback.json"; done
rm -rf "$L/x"; node_modules/.bin/esbuild lab/orcad-jit/client-entry.ts --bundle --platform=node --format=cjs --outfile="$L/client.cjs" --log-level=error; cp lab/orcad-jit/*.mjs "$L/"
