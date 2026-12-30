#!/usr/bin/env bash
set -euo pipefail

# Git waits forever on a stalled connection; give up after 30s below 1 KB/s so it can retry.
export GIT_HTTP_LOW_SPEED_LIMIT=1000 GIT_HTTP_LOW_SPEED_TIME=30

# Fetch one shallow pack instead of asking GitHub for tens of thousands of missing blobs.
fetch=(git fetch --refetch --no-tags --no-write-fetch-head --no-filter --depth="${1:-1}" origin "$(git rev-parse HEAD)")
first_fetch=("${fetch[@]}")
# A trickle can clear Git's low-speed threshold for minutes. Leave the retry uncapped.
if [[ "${RUNNER_OS:-}" == Linux && "${GITHUB_EVENT_NAME:-}" == pull_request ]] && command -v timeout >/dev/null; then
  first_fetch=(timeout 75s "${fetch[@]}")
fi

# Git Bash reports near-zero CPU time for native git.exe even on large checkouts.
duration='%R s'
if [[ "${RUNNER_OS:-}" != Windows ]]; then
  duration+=' (%U s user, %S s system)'
fi

TIMEFORMAT="Checkout fetch took $duration"
time "${first_fetch[@]}" || {
  echo "Checkout fetch exited with status $?. Retrying the same commit."
  time "${fetch[@]}" ||
    echo "::warning::Full pack unavailable. Git will fetch missing files during checkout."
}

TIMEFORMAT="Checkout expansion took $duration"
time git sparse-checkout disable || time git sparse-checkout disable
