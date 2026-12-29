#!/bin/sh
# build-phone.sh <checkout with node_modules>: one file for the runner
set -e
D=$(cd "$(dirname "$0")" && pwd); T=$(mktemp -d); sed "s#REPO/#$1/#" "$D/phone.ts" > "$T/phone.ts"
(cd "$1" && NODE_PATH="$1/node_modules" node_modules/.bin/esbuild "$T/phone.ts" --bundle --platform=node --format=cjs --outfile="$D/phone.cjs" --alias:#shared="$1/src/shared" --external:bufferutil --external:utf-8-validate --log-level=warning --legal-comments=none)
rm "$T/phone.ts"; rmdir "$T"
