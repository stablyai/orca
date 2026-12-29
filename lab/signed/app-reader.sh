#!/bin/bash
# LAB ONLY. The shared reader code in the signed app with its own modules, then the 2 s edge. Rule: FINAL-RULE.md part 7
set -uo pipefail; H=$(cd "$(dirname "$0")" && pwd); cd "$LAB"; R=$LAB/report.txt; bash "$H/broken.sh" "$LAB/broken"
for side in before final; do
  [ $side = before ] && A=$LAB/main/Orca.app || A=$LAB/pr/Orca.app; d=$LAB/ar-$side; mkdir -p "$d"; cp "readers/$side.cjs" "$d/r.cjs"; mkdir -p "$d/node_modules/node-pty/lib"; echo "module.exports=require('$A/Contents/Resources/app.asar/node_modules/node-pty/lib/utils.js')" > "$d/node_modules/node-pty/lib/utils.js"
  echo 'const r=require("module").createRequire(__filename);let k;try{k=typeof r("node-pty/lib/utils").loadNativeModule("pty").module.readProcessTable}catch(e){k=String(e).slice(0,300)}console.log("PROBE",process.env.SIDE,process.versions.electron,k)' > "$d/probe.cjs"
  SIDE=$side ELECTRON_RUN_AS_NODE=1 "$A/Contents/MacOS/Orca" "$d/probe.cjs" 2>&1 | tail -1 >> "$R"
  for c in ok stalls exits killed hangs garbage crashes missing; do
    if [ $c = ok ]; then unset SHORT; export ORCA_DARWIN_PROCESS_QUERY_BIN=$A/Contents/MacOS/orca-process-query; else export ORCA_DARWIN_PROCESS_QUERY_BIN=$LAB/broken/$c SHORT=1; fi
    SIDE=$side RT=app ELECTRON_RUN_AS_NODE=1 "$A/Contents/MacOS/Orca" "$d/r.cjs" $c 2>&1 | grep READER >> "$R"; done; unset SHORT ORCA_DARWIN_PROCESS_QUERY_BIN
done
for side in before final; do mkdir -p "edge-$side"; python3 -I - "readers/$side.cjs" "edge-$side/r.cjs" <<'P'
import re,sys
s,n=re.subn(r'\[0, ?(?:2e3|2000), ?(?:6e3|6000)\]','[0, +process.env.GAP]',open(sys.argv[1]).read()); assert n==1,n; open(sys.argv[2],'w').write(s)
P
done
export ORCA_DARWIN_PROCESS_QUERY_BIN=$LAB/broken/exits SHORT=1
for _ in $(seq 25); do for g in 1900 1970 2000 2030 2200; do for side in before final; do echo "$g $(GAP=$g SIDE=$side RT=edge node "edge-$side/r.cjs" exits 2>&1 | grep READER)" >> edge.txt; done; done; done
echo DONE >> "$R"
