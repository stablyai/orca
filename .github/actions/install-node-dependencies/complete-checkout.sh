#!/usr/bin/env bash
set -euo pipefail

# Fetch one shallow pack instead of asking GitHub for tens of thousands of missing blobs.
git fetch --refetch --no-tags --no-write-fetch-head --no-filter --depth="${1:-1}" origin "$(git rev-parse HEAD)" ||
  echo "::warning::Full pack unavailable. Git will fetch missing files during checkout."
git sparse-checkout disable
