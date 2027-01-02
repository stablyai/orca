#!/bin/bash
# build.sh NAME big|small [order]
W=$(cd "$(dirname "$0")/.."; pwd); cd $W; for v in $(env | grep -o '^ORCA_[A-Z_]*'); do unset $v; done
export TMPDIR=$HOME/.cache/tmp-offload ORCAD_BUN_EXECUTABLE=$W/node_modules/bun/bin/bun.exe; L=$HOME/.cache/blp; D=config/scripts/desktop-build; N="nice node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON"
if [ $2 = big ]; then $N $D/build-desktop-bun-aot-runtime.mjs --out-dir $L/$1 ${3:+--aot-order $3} 2>&1 | grep -E "Built|rror"
else [ -n "$3" ] && { cp $D/orca-daemon-aot.order /tmp/keep.order.$$; cp $3 $D/orca-daemon-aot.order; }; $N $D/build-daemon-jit-runtime.mjs --out-dir $L/$1 2>&1 | grep -E "Built|rror"; [ -n "$3" ] && mv /tmp/keep.order.$$ $D/orca-daemon-aot.order; fi; true
