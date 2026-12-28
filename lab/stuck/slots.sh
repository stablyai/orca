#!/bin/bash
# LAB ONLY: two releases side by side for the stuck-chat rounds. usage: slots.sh <lab dir with v324/ and v325/>
set -euo pipefail; L=$1; H=$(dirname "$0"); rm -rf "$L/slots"; mkdir -p "$L/slots"
VS=${VS:-v324 v325}; for v in $VS; do
  (cd "$L/$v" && shasum -a 256 -c SHA256); x=$L/x; rm -rf "$x"; mkdir "$x"; tar xzf "$L/$v"/orca-server-*.tar.gz -C "$x" --strip-components=1
  n=$(cat "$x/orcad/.version"); grep -rq orca-lab.log "$x/orcad" || { echo "$v has no log lines"; exit 1; }
  mkdir "$L/slots/$v"; mv "$x/orcad" "$L/slots/$v/orcad-$n"; mv "$x/runtimes" "$L/slots/$v/runtimes"; echo "$v $n"; echo "$n" > "$L/slots/$v.name"
done
rm -rf "$x"; j=; for v in $VS; do j="$j${j:+,}\"$v\":{\"node\":\"$(cat "$L/slots/$v.name")\"}"; done; echo "{$j}" > "$L/slots/versions.json"; cat "$L/slots/versions.json"
E=(node_modules/.bin/esbuild --bundle --platform=node --format=cjs --log-level=error)
"${E[@]}" "$H/../perf/client-entry.ts" --outfile="$L/client.cjs"; "${E[@]}" "$H/../chat/params-entry.ts" --outfile="$L/params.cjs"; cp "$H/../perf/perf.mjs" "$H/../chat/kiro-cli" "$L/"
