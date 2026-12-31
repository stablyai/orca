#!/bin/bash
# rows.sh <out> <file with rows: scenario rate delay runtime>: each row at five flood lengths, ours and main one after the other in this job, the order alternating
set -euo pipefail
cd "$(dirname "$0")"
out=$1 round=0
for seconds in 5.4 5.6 5.8 6.0 6.2; do
  round=$((round + 1)); names='finalg mainfg'; if [ $((round % 2)) = 0 ]; then names='mainfg finalg'; fi
  while read -r scenario rate delay runtime; do
    for name in $names; do
      home=$(mktemp -d); mkdir "$home/data"
      env -i PATH="$PATH" HOME="$home" ORCA_USER_DATA="$home/data" ORCA_USER_DATA_PATH="$home/data" ORCA_BACKGROUND_LAUNCH=1 ORCA_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 \
        BUN_EXE="$BUN_EXE" MODULES_TREE="$MODULES_TREE" SECS=$seconds QUIET=0 VIEW=8 timeout 90 node one.mjs "$name" "$runtime" "$rate" "$delay" "$scenario" < /dev/null | jq -c --arg s "$seconds" --arg load "$(cut -d' ' -f1 /proc/loadavg)" '. + {seconds: $s, load: $load}' | tee -a "$out"
    done
  done < "$2"
done
