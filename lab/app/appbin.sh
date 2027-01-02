#!/bin/sh
# The app in the user's service group, as a desktop session starts it.
exec systemd-run --user --scope --quiet --collect -- "${APPFILE:-/opt/Orca/orca-ide}" "$@"
