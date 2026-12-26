#!/bin/bash
# as root: writes a line whenever a relay shell of the window starts or ends
old=
while :; do now=$(for p in $(pgrep -x 'bash|sh'); do [ "$p" = "$$" ] || { [ "$(readlink /proc/$p/cwd)" = /mnt/c/Windows ] && [ -n "$(pgrep -P $p -x cat)" ] && echo -n "$p "; }; done); [ "$now" = "$old" ] || echo "$(date -u +%T.%3N) relays: $now"; old=$now; sleep 0.3; done
