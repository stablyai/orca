#!/bin/bash
# LAB ONLY. usage: final.sh <lab dir with slots, readers and other-helper>; prints the arms. Rule: FINAL-RULE.md
set -euo pipefail; L=$1; S=$L/slots; H=$(cd "$(dirname "$0")" && pwd); N=$(cat "$S/final.name"); [ "$(uname -m)" = arm64 ] && X= || X=$L/other-helper
bash "$H/broken.sh" "$L/broken" $X >&2
for k in missing noexec altered; do cp -cR "$S/final" "$S/f-$k"; f=$S/f-$k/orcad-$N/bin/orca-process-query; [ -x "$f" ]
  case $k in missing) rm "$f" ;; noexec) chmod 644 "$f" ;; altered) printf x >> "$f" ;; esac; done
python3 -I - "$S" "$N" <<'P'
import json,sys
p=sys.argv[1]+'/versions.json'; d=json.load(open(p))
for k in ('missing','noexec','altered'): d['f-'+k]={'node':sys.argv[2]}
json.dump(d,open(p,'w'))
P
# Part 2: Node with the slot's node-pty, and a compiled Bun program with the helper where a Bun server has it.
helper=$S/final/orcad-$N/bin/orca-process-query
for side in before final; do
  n=$(cat "$S/$side.name"); d=$S/$side/orcad-$n; cp "$L/readers/$side.cjs" "$d/lab-reader.cjs"; node=$(echo "$S/$side"/runtimes/node-*/bin/node)
  b=$L/bun-$side; mkdir -p "$b/bin"; cp "$L/readers/$side-bun" "$b/orcad"; chmod 755 "$b/orcad"; cp "$helper" "$b/bin/"
  for c in ok stalls exits killed hangs garbage crashes ${X:+arch}; do
    if [ $c = ok ]; then export ORCA_DARWIN_PROCESS_QUERY_BIN="$helper"; unset SHORT; else export ORCA_DARWIN_PROCESS_QUERY_BIN="$L/broken/$c" SHORT=1; fi
    SIDE=$side RT=node "$node" "$d/lab-reader.cjs" $c 2>&1 | tail -3 >> "$L/reader.txt" &
    SIDE=$side RT=bun "$b/orcad" $c 2>&1 | tail -3 >> "$L/reader.txt" & wait
  done; unset ORCA_DARWIN_PROCESS_QUERY_BIN; export SHORT=1; mv "$b/bin/orca-process-query" "$b/gone"
  SIDE=$side RT=bun "$b/orcad" missing 2>&1 | tail -3 >> "$L/reader.txt"; rm "$d/lab-reader.cjs"
done; cat "$L/reader.txt" >&2
echo "beforeA,finalA,oldexits,f-missing,f-noexec,f-altered,f-garbage,f-exits,f-killed,f-hangs${X:+,f-arch}"
