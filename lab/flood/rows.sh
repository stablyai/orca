#!/bin/bash
# rows.sh <out> <file with rows: scenario rate delay runtime [link bytes/s]>: each row at five flood lengths, all builds one after the other in this job, the first one changing
set -euo pipefail
cd "$(dirname "$0")"
out=$1 round=0
read -ra names <<< "${NAMES:-finalg mainfg}"
for seconds in ${LENGTHS:-5.4 5.6 5.8 6.0 6.2}; do
  while read -r scenario rate delay runtime link; do
    for i in "${!names[@]}"; do
      name=${names[$(((i + round) % ${#names[@]}))]}
      home=$(mktemp -d); mkdir "$home/data"
      env -i PATH="$PATH" HOME="$home" ORCA_USER_DATA="$home/data" ORCA_USER_DATA_PATH="$home/data" ORCA_BACKGROUND_LAUNCH=1 ORCA_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 \
        BUN_EXE="$BUN_EXE" MODULES_TREE="$MODULES_TREE" SECS=$seconds QUIET=0 VIEW=8 ${link:+LINK=$link} timeout 120 node one.mjs "$name" "$runtime" "$rate" "$delay" "$scenario" < /dev/null | jq -c --arg s "$seconds" --arg link "${link:-0}" --arg load "$(cut -d' ' -f1 /proc/loadavg)" '. + {seconds: $s, link: $link, load: $load}' | tee -a "$out"
    done
  done < "$2"
  round=$((round + 1))
done
