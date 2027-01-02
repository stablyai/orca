#!/bin/bash
set -euo pipefail
node_modules/.bin/esbuild scratch/hang/driver.ts --bundle --platform=node --format=cjs \
  --external:cpu-features --external:electron '--external:*.node' --outfile="$1" --log-level=error
