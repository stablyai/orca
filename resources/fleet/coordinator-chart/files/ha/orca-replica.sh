#!/bin/sh
# Entry of the orca container of an HA replica. It holds no Kubernetes token and no replica-store keys: the
# supervisor container restores user data and writes go.json for its term; this starts orca for that term and
# records how it ended. The fence: orca starts only while the lease file the supervisor keeps current
# (ORCA_COORDINATOR_LEASE_FILE) names this term with time left, and lease-fence.mjs kills it once that lapses.
set -u
run=${ORCA_HA_RUN_DIR:-/run/orca-ha}
here=$(dirname "$0")
EXIT_SELF_FENCE=86
record() { # <code>: the supervisor reads how this term's orca ended (86: fenced).
  printf '{"epoch":%s,"code":%s}\n' "$epoch" "$1" > "$run/exited-$epoch.json.tmp" && mv "$run/exited-$epoch.json.tmp" "$run/exited-$epoch.json"
}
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
if ! node "$here/lease-fence.mjs" check "$ORCA_COORDINATOR_LEASE_FILE" "$epoch"; then
  record "$EXIT_SELF_FENCE"
  exit "$EXIT_SELF_FENCE"
fi
set -- ${ORCA_HA_ORCA_COMMAND:-/bin/sh /opt/orca-coordinator/scripts/start.sh}
# Its own process group, so the fence kills everything orca started.
command -v setsid >/dev/null 2>&1 && set -- setsid "$@"
"$@" &
child=$!
node "$here/lease-fence.mjs" watch "$ORCA_COORDINATOR_LEASE_FILE" "$epoch" "$child" &
watcher=$!
trap 'kill -TERM "$child" 2>/dev/null' TERM INT
wait "$child"; code=$?
# A trap interrupts the first wait; wait again for the real exit status.
kill -0 "$child" 2>/dev/null && { wait "$child"; code=$?; }
kill "$watcher" 2>/dev/null
# Ended with its lease gone: fenced, whatever signal it died of.
node "$here/lease-fence.mjs" check "$ORCA_COORDINATOR_LEASE_FILE" "$epoch" 2>/dev/null || code=$EXIT_SELF_FENCE
record "$code"
echo "orca-replica: orca for term $epoch exited with $code"
exit "$code"
