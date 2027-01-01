#!/usr/bin/env bash
# Usage: complete-checkout.sh [depth] [minutes for all tries]
set -euo pipefail

# Git waits forever on a stalled connection; give up after 30s below 1 KB/s so it can retry.
export GIT_HTTP_LOW_SPEED_LIMIT=1000 GIT_HTTP_LOW_SPEED_TIME=30

limit=$((${2:-6} * 60))
commit=$(git rev-parse HEAD)
# Fetch one shallow pack instead of asking GitHub for tens of thousands of missing blobs.
fetch=(git fetch --refetch --no-tags --no-write-fetch-head --no-filter --depth="${1:-1}" origin "$commit")
next_fetch=("${fetch[@]}")
# A trickle can clear Git's low-speed threshold for minutes. Leave the retries uncapped.
if [[ "${RUNNER_OS:-}" == Linux && "${GITHUB_EVENT_NAME:-}" == pull_request ]] && command -v timeout >/dev/null; then
  next_fetch=(timeout 75s "${fetch[@]}")
fi
lost_connection='Operation too slow|Could not resolve host|Failed to connect|Connection (reset|refused|timed out|was reset|was aborted)|Broken pipe|early EOF|Empty reply from server|RPC failed; curl (7|16|18|28|35|52|55|56|92) |error: (429|50[0234])'
lost_connection+='|non-properly terminated|unexpected eof|SSL_ERROR_SYSCALL|SSL connection timeout|schannel: failed to receive handshake|getpeername\(\) failed'

# Git Bash reports near-zero CPU time for native git.exe even on large checkouts.
duration='%R s'
if [[ "${RUNNER_OS:-}" != Windows ]]; then
  duration+=' (%U s user, %S s system)'
fi

TIMEFORMAT="Checkout fetch took $duration"
errors=$(mktemp)
failed_tries=0
unknown_errors=0
# Jobs start together, and macOS's old bash seeds RANDOM almost alike on every runner.
RANDOM=$(cksum <<<"$RANDOM $$ ${RUNNER_NAME:-} ${GITHUB_RUN_ID:-}" | cut -d ' ' -f 1)
for wait in 10 20 40 60 0; do
  status=0
  time "${next_fetch[@]}" 2>"$errors" || status=$?
  cat "$errors" >&2
  if ((status == 0)); then break; fi
  failed_tries=$((failed_tries + 1))
  next_fetch=("${fetch[@]}")

  reason=$(grep -oE "$lost_connection" "$errors" | sed -n 1p || true)
  if ((status == 124)); then reason='still running after 75 s'; fi
  # Jobs that stall together must not retry together: wait 50% to 150% of the pause.
  pause=$((wait * (50 + RANDOM % 101) / 100))
  if [[ -z "$reason" ]]; then
    # Waiting may not help here, so try once more at once.
    unknown_errors=$((unknown_errors + 1))
    if ((unknown_errors > 1)); then break; fi
    reason='unknown error' pause=0
  elif ((failed_tries > 1 && SECONDS + pause + GIT_HTTP_LOW_SPEED_TIME > limit)); then
    break
  fi
  if ((wait == 0)); then break; fi
  echo "Checkout retry $failed_tries: $reason; next try in $pause s"
  sleep "$pause"
done
if ((status != 0)); then
  echo "::warning::Full pack unavailable after $failed_tries tries in $SECONDS s. Git will fetch missing files during checkout."
fi

TIMEFORMAT="Checkout expansion took $duration"
time git sparse-checkout disable || {
  failed_tries=$((failed_tries + 1))
  time git sparse-checkout disable
}

# After trouble, prove that every file of the same commit is here and unchanged.
is_complete() {
  [[ "$(git rev-parse HEAD)" == "$commit" ]] &&
    git ls-files -t | awk '/^S/ { left_out = 1 } END { exit left_out }' && git diff --quiet HEAD
}
if ((failed_tries > 0)) && ! is_complete; then
  echo "::error::The working tree differs from the commit. Rerun this job."
  exit 1
fi
