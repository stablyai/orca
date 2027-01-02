#!/bin/bash
# Usage: bundle.sh <out dir>
set -euo pipefail
for name in driver desktop switch; do
  node_modules/.bin/esbuild "scratch/hang/$name.ts" --bundle --platform=node --format=cjs \
    --external:cpu-features --external:electron '--external:*.node' --outfile="$1/$name.cjs" --log-level=error
done
