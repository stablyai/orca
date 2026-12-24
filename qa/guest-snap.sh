#!/bin/bash
# snap.sh <label> [folder] : one line per project
cd "${2:-$HOME/w4}" && for d in */; do d=${d%/}; printf '%s %s: %s | a.txt=%s\n' "$1" "$d" "$(ls "$d" | tr '\n' ' ')" "$(tr '\n' ',' < "$d/a.txt")"; done
