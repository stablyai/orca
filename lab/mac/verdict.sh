#!/bin/bash
# SCRATCH. verdict.sh <report>: fails unless the report ended and nothing in it went wrong.
[ -f "$1" ] || { echo "no report"; exit 1; }
bad=$(grep -E 'cannot log in|connect [0-9]+ FAILED|VITEST FAILED|TERMINAL LOST|WRONG SERVER|CHAT FAILED' "$1" | sort | uniq -c)
grep -q '^CHECKS_DONE' "$1" || bad="$bad did not finish"
[ -z "$bad" ] && { echo "GOOD: $(grep -c '^RUNNING' "$1") servers as expected, $(grep -c 'SAME SHELL' "$1") terminal checks"; exit 0; }
echo "BAD: $bad"; exit 1
