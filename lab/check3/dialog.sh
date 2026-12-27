#!/bin/sh
# LAB ONLY. dialog.sh <0|1> <stamp file> <tag half> <tag half>: prints a dialog, so its words are never in the echoed command.
cat "$(dirname "$0")/agent-60k.txt"
date +%s%3N > "$2"
if [ "$1" = 0 ]; then
  printf '%s\n' 'Do you trust the files in this folder?' '1. Yes, proceed' '2. No, exit' 'Press enter to continue'
else
  printf '%s\n' 'Update available! 0.157.0 -> 0.158.0' '1. Update now' '2. Skip' 'Press enter to continue'
fi
printf '%s%s' "$3" "$4"
read -r _
