#!/bin/bash
# LAB ONLY. The shared reader code in the signed app with its own modules, then the 2 s edge. Rule: FINAL-RULE.md part 7
set -uo pipefail; H=$(cd "$(dirname "$0")" && pwd); cd "$LAB"; R=$LAB/report.txt; bash "$H/broken.sh" "$LAB/broken"
for side in before final; do
  [ $side = before ] && A=$LAB/main/Orca.app || A=$LAB/pr/Orca.app; d=$LAB/ar-$side; mkdir -p "$d"; cp "readers/$side.cjs" "$d/r.cjs"; mkdir -p "$d/node_modules/node-pty/lib"; echo "module.exports=require('$A/Contents/Resources/node_modules/node-pty/lib/utils.js')" > "$d/node_modules/node-pty/lib/utils.js"
  echo 'const r=require("module").createRequire(__filename);let k;try{k=typeof r("node-pty/lib/utils").loadNativeModule("pty").module.readProcessTable}catch(e){k=String(e).slice(0,300)}console.log("PROBE",process.env.SIDE,process.versions.electron,k)' > "$d/probe.cjs"
  SIDE=$side ELECTRON_RUN_AS_NODE=1 "$A/Contents/MacOS/Orca" "$d/probe.cjs" 2>&1 | tail -5 | tee -a "$R" | grep "PROBE .* function" || { echo "the built-in reader of the app does not load"; tail -5 "$R"; exit 1; }
  for c in ok stalls exits killed hangs garbage crashes missing; do
    if [ $c = ok ]; then unset SHORT; export ORCA_DARWIN_PROCESS_QUERY_BIN=$A/Contents/MacOS/orca-process-query; else export ORCA_DARWIN_PROCESS_QUERY_BIN=$LAB/broken/$c SHORT=1; fi
    SIDE=$side RT=app ELECTRON_RUN_AS_NODE=1 "$A/Contents/MacOS/Orca" "$d/r.cjs" $c 2>&1 | grep READER >> "$R"; done; unset SHORT ORCA_DARWIN_PROCESS_QUERY_BIN
done
echo DONE >> "$R"
