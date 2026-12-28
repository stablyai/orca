#!/bin/sh
# Test host only. One slow command: once the old server is gone, an attempt to take the busy activation lock hangs until the lock is free, and then a moment more.
case "$1" in */.orcad-activation-transaction/.install-lock)
  if [ -e /tmp/closed ] && [ -d "$1" ]; then
    echo "$(date +%s.%N) held" >> /tmp/held.txt; n=0
    while [ -d "$1" ] && [ $n -lt 400 ]; do sleep 0.02; n=$((n + 1)); done
    sleep "$(cat /tmp/hold-after)"; echo "$(date +%s.%N) goes on" >> /tmp/held.txt
  fi ;;
esac
exec /usr/bin/mkdir.real "$@"
