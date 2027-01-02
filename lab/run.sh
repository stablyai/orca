#!/bin/bash
# run.sh KIND EXE NAME [rest]
W=$(cd "$(dirname "$0")/.."; pwd); cd $W; for v in $(env | grep -o '^ORCA_[A-Z_]*'); do unset $v; done
export PKG=${PKG:-$HOME/.cache/blp/pkg/deb/opt/Orca} TMPDIR=$HOME/.cache/tmp-offload; O=$HOME/.cache/blp/r/$3; mkdir -p $O $TMPDIR
timeout 400 node_modules/.bin/bun --conditions=orca-source --tsconfig-override=$W/tsconfig.json lab/daemon.ts $1 $2 $O ${4:-20}
