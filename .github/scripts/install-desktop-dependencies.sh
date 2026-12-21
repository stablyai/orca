#!/usr/bin/env bash
set -euo pipefail

# The install hook of ssh2's optional cpu-features compiles a Node addon the packager omits.
pnpm install --frozen-lockfile --ignore-scripts
pnpm rebuild bun
pnpm run postinstall
