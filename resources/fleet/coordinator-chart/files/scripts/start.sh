#!/bin/sh
# Main container of the coordinator pod: links its keys (link-identity.sh), then serves under an
# exclusive lock on the user-data directory (a second runtime on the same volume refuses to start).
set -eu
here=$(dirname "$0")
mkdir -p "$ORCA_USER_DATA_PATH" "$HOME/workspaces"
sh "$here/link-identity.sh"

: "${ORCA_PAIRING_ADDRESS:?the Service address hosts and clients dial}"
exec flock --no-fork --nonblock "$ORCA_USER_DATA_PATH/.kubernetes-serve.lock" \
  orca-ide serve --bind 0.0.0.0 --port "${ORCA_SERVE_PORT:-6768}" --pairing-address "$ORCA_PAIRING_ADDRESS" \
  --no-pairing --project-root "$HOME/workspaces"
