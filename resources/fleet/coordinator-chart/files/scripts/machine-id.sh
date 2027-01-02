#!/bin/sh
# Init container: this pod's own machine id, mounted over /etc/machine-id (the image's copy is the same in
# every pod). Kept in the home so a restart keeps it: Orca binds its sealed credentials to it.
set -eu
home=$1
saved="$home/.orca-machine-id"
valid() { printf '%s' "$1" | grep -Eq '^[0-9a-f]{32}$' && [ "$1" != 00000000000000000000000000000000 ]; }
id=$(cat "$saved" 2>/dev/null || true)
# A home whose credentials were sealed under the image's id before this init existed keeps that id.
if ! valid "$id" && [ -n "$(find "$home" -maxdepth 4 -name 'orcad-secret-store-*.json' 2>/dev/null | head -n 1)" ]; then
  id=$(cat /etc/machine-id 2>/dev/null || true)
fi
valid "$id" || id=$(tr -d '-' </proc/sys/kernel/random/uuid)
printf '%s\n' "$id" >"$saved"
printf '%s\n' "$id" >/run/orca-machine/machine-id
