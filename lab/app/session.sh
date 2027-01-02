#!/bin/bash
# session.sh app|user NAME ARM: one session in its own home; ends only what it started
set -u; cd "$(dirname "$0")"; W=$1 N=$2; export ARM=${3%2} LABHOME=$HOME/p/$N OUT=$HOME/out/$N APPBIN=$HOME/appbin.sh
export XDG_RUNTIME_DIR=/run/user/$(id -u) LAB_XDG=/run/user/$(id -u) DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$(id -u)/bus DISPLAY=:99 PW_TEST_SCREENSHOT_NO_FONTS_READY=1
# The app in the user's service group, as a desktop session starts it.
printf '#!/bin/sh\nexec systemd-run --user --scope --quiet --collect -- "%s" "$@"\n' "${APPFILE:-/opt/Orca/orca-ide}" > $APPBIN; chmod +x $APPBIN
mkdir -p $LABHOME $OUT; [ $W = app ] && cp -r /tmp/corpus/.claude /tmp/corpus/.codex $LABHOME/
echo "=== $N"; timeout ${TMO:-3600} node $W.mjs < /dev/null; r=$?
mkdir -p $OUT/applogs; cp -r $LABHOME/.config/orca/logs $OUT/applogs 2> /dev/null
pkill -9 -f daemon-entry; pkill -9 -f orca-terminal-host; pkill -9 -x orca-ide; sleep 3; mount | grep -o '/tmp/.mount_[^ ]*' | xargs -r -n1 fusermount3 -uz; rm -rf $LABHOME; exit $r
