#!/bin/bash
# LAB ONLY: the servers as they sit on a host. usage: slots.sh <x64|arm64> <lab dir with tpl1, rel1 and old/>
set -euo pipefail; L=$2; H=$(dirname "$0"); T=darwin-$1; d=$L/slots/bun; o=$L/slots/old; rm -rf "$L/slots" "$L/x"; mkdir -p "$d" "$o" "$L/x"
node config/scripts/orcad-distribution/server-artifact/pack-orcad-server-artifact.mjs --template "$L/tpl1" --target "$T" --expected-runtime node --out-dir "$L/nodepack"
tar xzf "$L/nodepack/orca-server-$T.tar.gz" -C "$L/x" --strip-components=1; nv=$(cat "$L/x/orcad/.version"); mv "$L/x/orcad" "$d/orcad-$nv"; mv "$L/x/runtimes" "$d/runtimes"
mkdir "$L/y"; zstd -dc "$L/rel1/orca-server-bun-$T.tar.zst" | tar xf - -C "$L/y" --strip-components=1; bv=$(cat "$L/y/orcad/.version"); mv "$L/y/orcad" "$d/orcad-$bv"
mkdir "$L/z"; tar xzf "$L/old/orca-server-$T.tar.gz" -C "$L/z" --strip-components=1; ov=$(cat "$L/z/orcad/.version"); mv "$L/z/orcad" "$o/orcad-$ov"; mv "$L/z/runtimes" "$o/runtimes"; echo "bun $bv node $nv old $ov"
[ "$ov" != "$nv" ] || { echo "old and main are the same build"; exit 1; }
echo "{\"schemaVersion\":1,\"pairs\":[{\"bun\":\"$bv\",\"node\":\"$nv\",\"bunRuntime\":\"1.5.0\"}],\"crashes\":[],\"failed\":null}" > "$d/orcad-runtime-fallback.json"
echo "{\"bun\":{\"bun\":\"$bv\",\"node\":\"$nv\"},\"old\":{\"node\":\"$ov\"}}" > "$L/slots/versions.json"
rm -rf "$L/x" "$L/y" "$L/z"; E="node_modules/.bin/esbuild --bundle --platform=node --format=cjs --log-level=error"
$E "$H/client-entry.ts" --outfile="$L/client.cjs"; $E "$H/../chat/params-entry.ts" --outfile="$L/params.cjs"; cp "$H"/perf.mjs "$H/../chat/kiro-cli" "$L/"; node "$H/agent-text.mjs" "$L/agent.txt"; clang -O2 -o "$L/usage" "$H/usage.c"
