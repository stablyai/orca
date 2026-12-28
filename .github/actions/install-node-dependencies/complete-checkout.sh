#!/usr/bin/env bash
set -euo pipefail

# Git waits forever on a stalled connection; give up after 30s below 1 KB/s so it can retry.
export GIT_HTTP_LOW_SPEED_LIMIT=1000 GIT_HTTP_LOW_SPEED_TIME=30

# Fetch one shallow pack instead of asking GitHub for tens of thousands of missing blobs.
fetch_full_pack() {
  git fetch --refetch --no-tags --no-write-fetch-head --no-filter --depth="$1" origin "$(git rev-parse HEAD)"
}

# Git Bash reports near-zero CPU time for native git.exe even on large checkouts.
duration='%R s'
if [[ "${RUNNER_OS:-}" != Windows ]]; then
  duration+=' (%U s user, %S s system)'
fi

TIMEFORMAT="Checkout fetch took $duration"
time fetch_full_pack "${1:-1}" || time fetch_full_pack "${1:-1}" ||
  echo "::warning::Full pack unavailable. Git will fetch missing files during checkout."

TIMEFORMAT="Checkout expansion took $duration"
time git sparse-checkout disable || time git sparse-checkout disable
