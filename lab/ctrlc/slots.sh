#!/bin/bash
# LAB ONLY: both servers and the daemon file as a host has them. usage: slots.sh <target> <lab dir with tpl, rel, daemon>
set -euo pipefail; T=$1; L=$2; H=$(cd "$(dirname "$0")" && pwd); d=$L/slots; P=$(uname | tr A-Z a-z); case $T in *arm64*) A=arm64;; *) A=x64;; esac
rm -rf "$d" "$L/x" "$L/y" "$L/nodepack"; mkdir -p "$d" "$L/x" "$L/y"
node config/scripts/orcad-distribution/server-artifact/pack-orcad-server-artifact.mjs --template "$L/tpl" --target "$T" --expected-runtime node --out-dir "$L/nodepack"
tar xzf "$L"/nodepack/orca-server-*.tar.gz -C "$L/x" --strip-components=1; nv=$(cat "$L/x/orcad/.version"); mv "$L/x/orcad" "$d/orcad-$nv"; mv "$L/x/runtimes" "$d/runtimes"
tar xzf "$L"/rel/orca-server-*.tar.gz -C "$L/y" --strip-components=1; bv=$(cat "$L/y/orcad/.version"); mv "$L/y/orcad" "$d/orcad-$bv"; echo "bun $bv node $nv on $P-$A"
echo "{\"schemaVersion\":1,\"pairs\":[{\"bun\":\"$bv\",\"node\":\"$nv\",\"bunRuntime\":\"$(cat config/.bun-version)\"}],\"crashes\":[],\"failed\":null}" > "$d/orcad-runtime-fallback.json"
node_modules/.bin/esbuild "$H/client-entry.ts" --bundle --platform=node --format=cjs --outfile="$L/client.cjs" --log-level=error; cp "$H/stress.mjs" "$L/"
node "$H/log-node-pty.mjs" "$d/orcad-$nv/node_modules/node-pty/lib/unixTerminal.js"
