#!/bin/sh
# Links the identity and SSH key that the `keys` init container materialized (in-memory, read-only
# mounts) into Orca's user data and HOME. Callable on its own (v2 runs it too); needs
# ORCA_USER_DATA_PATH and HOME; exits non-zero when it refuses.
# A regular file where a link belongs means Orca replaced the identity (an instance-id change or an
# interrupted rotation). Serving would fork the coordinator's identity, so stop and let an operator
# decide.
set -eu
ud=${ORCA_USER_DATA_PATH:?}
identity_dir=${ORCA_IDENTITY_DIR:-/run/orca-identity}
ssh_dir=${ORCA_SSH_KEY_DIR:-/run/orca-ssh}
mkdir -p "$ud" "$HOME/.ssh"
chmod 700 "$HOME/.ssh"

link() {
  if [ -L "$2" ]; then
    [ "$(readlink "$2")" = "$1" ] || ln -sfn "$1" "$2"
  elif [ -e "$2" ]; then
    echo "orca-coordinator: $2 is not the identity from its Secret; refusing to serve" >&2
    exit 1
  else
    ln -s "$1" "$2"
  fi
}
for f in orca-e2ee-keypair.json host-installation.json agent-session-authority.key; do
  [ -s "$identity_dir/$f" ] || { echo "orca-coordinator: identity file $f missing" >&2; exit 1; }
  link "$identity_dir/$f" "$ud/$f"
done
for f in id_ed25519 id_ed25519.pub; do
  [ -s "$ssh_dir/$f" ] || { echo "orca-coordinator: SSH key file $f missing" >&2; exit 1; }
  link "$ssh_dir/$f" "$HOME/.ssh/$f"
done
