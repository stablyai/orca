#!/bin/bash
# SCRATCH, disposable CI machine: when does the browser start fail, and is it the same on Node?
set -u; [ -n "${GITHUB_ACTIONS:-}" ] || exit 9; B='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'; T=darwin-$(node -p process.arch); W=$HOME/br; mkdir -p "$W"
tar -xzf "$LAB"/pack1/*.tar.gz -C "$W"; bun=$(find "$W" -type f -name orcad -perm +111 | head -1)
node config/scripts/orcad-distribution/server-artifact/pack-orcad-server-artifact.mjs --template "$LAB/tpl1" --target "$T" --expected-runtime node --out-dir "$W/np" >/dev/null; mkdir "$W/n"; tar -xzf "$W/np/orca-server-$T.tar.gz" -C "$W/n" --strip-components=1
nd=$(ls -d "$W"/n/runtimes/node-*/bin/node); ls "$(dirname "$bun")" "$W/n/orcad" | grep agent-browser
one() { # one <name> <command...>
  local n=$1 p=$W/$1; shift; mkdir -p "$p"; echo "== $n at $(date +%T)"
  ORCA_USER_DATA=$p ORCA_BROWSER_EXECUTABLE=$B "$@" --json --port 0 > "$p/out" 2>&1 & local pid=$!
  for _ in $(seq 120); do grep -q orca_server_ready "$p/out" && break; sleep 1; done; sleep 60; grep -iE "browser|chrom" "$p/out" | cut -c1-600 | head -12
  kill $pid; wait $pid 2>/dev/null; sleep 3
}
one bun-1 "$bun"; one node-1 "$nd" "$W/n/orcad/orcad.js"; one bun-2 "$bun"; one node-2 "$nd" "$W/n/orcad/orcad.js"
