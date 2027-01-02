#!/bin/bash
# setup.sh ROOT: packages only, no install scripts
set -euo pipefail; cd "$1"; pnpm install --frozen-lockfile --ignore-scripts > /tmp/pnpm.log; pnpm rebuild bun > /dev/null; pnpm run build:packages > /dev/null
