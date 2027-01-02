#!/bin/bash
set -euo pipefail
: "${DBUS_SESSION_BUS_ADDRESS:?Use the sealed test bus first}"
: "${XDG_RUNTIME_DIR:?Use the private runtime directory first}"
if busctl --user status org.freedesktop.secrets >/dev/null 2>&1; then
  echo 'Refusing an already-owned secret service'
  exit 2
fi
mkdir -m 700 -p "$XDG_RUNTIME_DIR/keyring"
gnome-keyring-daemon --foreground --unlock --components=secrets --control-directory="$XDG_RUNTIME_DIR/keyring" <<< 'invented-qa-keyring-password' >"$XDG_RUNTIME_DIR/keyring-daemon.log" 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true' EXIT
for ((i=0;i<35;i++)); do
  if busctl --user status org.freedesktop.secrets 2>/dev/null | grep -q "PID=$pid"; then break; fi
  kill -0 "$pid"
  sleep .1
done
busctl --user status org.freedesktop.secrets | grep -q "PID=$pid"
printf %s 'invented-private-secret' | timeout 5 secret-tool store --label 'Isolated QA probe' qaProbe "$pid"
test "$(timeout 5 secret-tool lookup qaProbe "$pid")" = 'invented-private-secret'
printf 'Private GNOME keyring PID %s passed a write/read probe\n' "$pid"
timeout 5 secret-tool clear qaProbe "$pid"
"$@"
