#!/bin/sh
# Entry of the orca container of an HA replica. It holds no Kubernetes token and no replica-store keys: the
# supervisor container restores user data and writes go.json for its term; this starts orca for that term and
# records how it ended. orca fences itself on the lease file the supervisor keeps current (ORCA_COORDINATOR_LEASE_FILE).
set -u
run=${ORCA_HA_RUN_DIR:-/run/orca-ha}
while :; do
  epoch=$(node -e 'try{const g=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));if(Number.isSafeInteger(g.epoch)&&g.epoch>=1)console.log(g.epoch)}catch{}' "$run/go.json")
  [ -n "$epoch" ] && [ ! -e "$run/exited-$epoch.json" ] && break
  sleep 0.2
done
echo "orca-replica: starting orca for term $epoch"
export ORCA_COORDINATOR_EPOCH="$epoch"
export ORCA_COORDINATOR_LEASE_FILE="$run/lease.json"
export ORCA_COORDINATOR_ANNOUNCE_FILE="$run/announce.json"
export ORCA_COORDINATOR_STATUS_FILE="$run/status.json"
export ORCA_HA_HANDOVER_FILE="$run/handed-over.json"
export IDENTITY_WITNESS=off
set -- ${ORCA_HA_ORCA_COMMAND:-/bin/sh /opt/orca-coordinator/scripts/start.sh}
"$@" &
child=$!
trap 'kill -TERM "$child" 2>/dev/null' TERM INT
wait "$child"; code=$?
# A trap interrupts the first wait; wait again for the real exit status.
kill -0 "$child" 2>/dev/null && { wait "$child"; code=$?; }
printf '{"epoch":%s,"code":%s}\n' "$epoch" "$code" > "$run/exited-$epoch.json.tmp" && mv "$run/exited-$epoch.json.tmp" "$run/exited-$epoch.json"
echo "orca-replica: orca for term $epoch exited with $code"
exit "$code"
