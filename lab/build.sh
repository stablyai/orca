#!/bin/bash
# build.sh ROOT OUTDIR [builder args]: one shipped-style build, timed
set -euo pipefail; O=$2; cd "$1"; shift 2; export ORCAD_BUN_EXECUTABLE=$PWD/node_modules/bun/bin/bun.exe; SECONDS=0
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON config/scripts/desktop-build/build-desktop-bun-aot-runtime.mjs --out-dir "$O" "$@" | grep -E 'Built|Smoke|Recorded'; echo "wall $SECONDS s: $O $*"
