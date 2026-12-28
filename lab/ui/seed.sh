#!/bin/sh
set -e
cd /home/tester
git config --global user.name 'Lab Tester'; git config --global user.email lab@example.invalid; git config --global init.defaultBranch main
mkdir -p demo/src plain/notes; cd demo; git init -q
printf '# Demo\n\nA made-up project.\n' > README.md
printf 'export function greet(name) {\n  return `Hello, ${name}`\n}\n' > src/greet.js
printf 'needle_one = 1\nother = 2\nneedle_two = 3\n' > src/values.py
for i in $(seq 1 300); do echo "row $i"; done > rows.txt
git add -A; git commit -qm 'First commit'
cd ../plain; echo 'plain needle_three' > notes/a.txt; echo 'top' > top.txt
