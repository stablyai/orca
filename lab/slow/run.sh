#!/bin/bash
# SCRATCH: does a slow first browser start fail the first command? run.sh <archive>
set -u; A=$(realpath "$1"); S=config/scripts/orcad-distribution/server-artifact/smoke-orcad-server-artifact.mjs; D=$HOME/slow; mkdir -p "$D"; R=$D/report.txt; : > "$R"
CH=$(command -v google-chrome)
slow() { # slow <name> <what it does before Chrome>
  printf '#!/bin/bash\necho "  wrapper: $(date +%%T.%%1N) started with $# arguments" >> %s\n%s\necho "  wrapper: $(date +%%T.%%1N) starts Chrome" >> %s\nexec %s "$@"\n' "$D/wrap.log" "$2" "$D/wrap.log" "$CH" > "$D/$1"; chmod 755 "$D/$1"; }
slow wait12 'sleep 12'; slow wait25 'sleep 25'; slow wait45 'sleep 45'; slow wait75 'sleep 75'; slow hang 'exec sleep 1000'; slow dies 'exit 1'
one() { # one <title> <script> <browser>
  local t=$SECONDS; : > "$D/wrap.log"; echo "=== $1" | tee -a "$R"
  timeout 280 node "$2" --archive "$A" --browser "$3" > "$D/out.txt" 2>&1; local c=$?
  grep -vE 'checksum|^installed|orca-terminal-host|paired and saw|^    at |Node.js v|throw new|^ *\^$|^file:' "$D/out.txt" | grep -v '^$' | head -60 | tee -a "$R"; head -8 "$D/wrap.log" | tee -a "$R"
  echo "=> exit $c after $((SECONDS-t)) s" | tee -a "$R"; pkill -x sleep; }
for i in 1 2 3; do one "new check, plain Chrome, $i" $S "$CH"; done
one "old check, Chrome 12 s late" lab/slow/old-smoke.mjs "$D/wait12"
for w in 12 25 45 75; do one "what a client sees, Chrome $w s late" lab/slow/probe.mjs "$D/wait$w"; done
for w in 12 25; do one "new check, Chrome $w s late" $S "$D/wait$w"; done
one "new check, browser ends at once" $S "$D/dies"
one "new check, browser hangs" $S "$D/hang"
one "what a client sees, browser hangs" lab/slow/probe.mjs "$D/hang"
echo ALL_DONE | tee -a "$R"
