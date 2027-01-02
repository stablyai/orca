#!/bin/bash
# Stands in for /usr/bin/nice: while /tmp/slow-unpack exists, an AppImage unpack is held still from 0.5 to 15.5 s.
if [ -e /tmp/slow-unpack ] && [[ "$*" == *--appimage-extract* ]]; then
  /usr/bin/nice.real "$@" & p=$!
  sleep 0.5; kill -STOP $p; sleep 15; kill -CONT $p; wait $p; exit $?
fi
exec /usr/bin/nice.real "$@"
