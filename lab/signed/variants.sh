#!/bin/bash
# LAB ONLY: broken stand-ins for the process reader, and whether a server with a changed package starts. usage: variants.sh <lab dir>; prints the arms.
set -euo pipefail; L=$1; S=$L/slots; N=$(cat "$S/after.name"); T=$(mktemp -d); B=$L/broken; mkdir "$B"
echo 'int main(void){return 1;}' > "$T/exits.c"; printf '#include <signal.h>\n#include <unistd.h>\nint main(void){kill(getpid(),SIGKILL);}\n' > "$T/killed.c"; printf '#include <unistd.h>\nint main(void){for(;;)pause();}\n' > "$T/hangs.c"
K="garbage exits killed hangs"; for k in exits killed hangs; do cc -o "$B/$k" "$T/$k.c"; done; head -c 4096 /dev/urandom > "$B/garbage"
[ "$(uname -m)" = arm64 ] || { K="$K arch"; cp "$L/other-helper" "$B/arch"; }
chmod 755 "$B"/*; file "$B"/* >&2
starts() { # <slot>
  local h=$T/h-$1 p; mkdir -p "$h"; env -i HOME="$h" PATH=/usr/bin:/bin ORCA_USER_DATA="$h/u" ORCA_BACKGROUND_LAUNCH=1 ORCA_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 ORCA_ORCAD_MANAGED_ACTIVATION_ROOT="$h/act" \
    "$S/$1"/runtimes/node-*/bin/node "$S/$1/orcad-$N/orcad.js" --json --port 0 > "$h/out" 2> "$h/err" & p=$!
  for _ in $(seq 60); do grep -q orca_server_ready "$h/out" && break; kill -0 $p 2>/dev/null || break; sleep 1; done
  if grep -q orca_server_ready "$h/out"; then echo "B1 $1 STARTS" >&2; kill $p; wait $p || true; else c=0; wait $p || c=$?; echo "B1 $1 DOES NOT START, exit $c: $(grep -o 'incomplete or altered' "$h/err" | head -1)" >&2; fi; pkill -9 -f "$h/" || true; }
starts after
for k in missing noexec altered; do cp -cR "$S/after" "$S/v-$k"; f=$S/v-$k/orcad-$N/bin/orca-process-query; [ -x "$f" ]
  case $k in missing) rm "$f" ;; noexec) chmod 644 "$f" ;; altered) printf x >> "$f" ;; esac; starts v-$k; done
echo "beforeA,afterA,$(for k in $K; do printf 'v-%s\n' $k; done | paste -sd, -)"
