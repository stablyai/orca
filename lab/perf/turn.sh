#!/bin/bash
# LAB ONLY: waits until this study may take one more Mac. At most 6 of ours, or 2 while others wait for a Mac.
set -uo pipefail; R=repos/$GITHUB_REPOSITORY/actions
macs() { # <branch> <jq filter on a job>   in runs that have not ended
  for s in in_progress queued; do gh api "$R/runs?branch=$1&status=$s&per_page=30" --jq '.workflow_runs[].id'; done | sort -u | while read -r id; do
    gh api "$R/runs/$id/jobs?per_page=100" --jq ".jobs[] | select((.labels | join(\",\") | test(\"macos|xcode\")) and ($2)) | .name"; done; }
sleep "${1:-0}"
while :; do
  ours=$({ macs nwparker/scratch-bun-ctrlc-full '.status == "in_progress" or .status == "queued"'; macs nwparker/scratch-bun-mac-measure2 '.status == "in_progress" or .status == "queued"'; } | wc -l)
  others=$({ macs nwparker/scratch-mac-daemon-adhoc '.status == "queued" and (now - (.created_at | fromdate)) > 120'; macs main '.status == "queued" and (now - (.created_at | fromdate)) > 120'; } | wc -l)
  limit=6; [ "$others" -gt 0 ] && limit=2
  echo "$(date -u +%T) ours $ours, others waiting $others, limit $limit"; [ $((ours + ${NEED:-1})) -le $limit ] && exit 0; sleep 420
done
