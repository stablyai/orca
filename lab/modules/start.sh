#!/bin/bash
# start.sh <name> <seconds>
M=~/.cache/bun-arm/modules; B=$M/w/base; D=$(dirname $(ls $M/w/slots/*/orcad-boot.js)); N=$(ls -d $M/w/slots/runtimes/node-*/bin/node)
mkdir -p $B/h $B/u
cd $B/h
env -i HOME=$B/h USER=bench SHELL=/bin/bash PATH=/usr/bin:/bin LANG=C.UTF-8 TERM=xterm-256color ORCA_USER_DATA=$B/u ORCA_BACKGROUND_LAUNCH=1 ORCA_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 ORCA_ORCAD_MANAGED_ACTIVATION_ROOT=$B/act MODLOG=$M/log-$1 MODFORCE=$M/force-$1 \
 timeout -k 40 $2 $N --disable-wasm-trap-handler --wasm-max-mem-pages=1024 --max-semi-space-size=${SEMI:-8} $D/orcad.js --json --port 0 > $M/out-$1 2>$M/err-$1
echo exit $?
