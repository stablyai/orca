#!/bin/bash
# as u: content.sh <label> <project>... ; names starting with "f" are plain folders
l=$1; shift; mkdir -p ~/w4
for n in "$@"; do mkdir -p ~/w4/$n && cd ~/w4/$n || exit 1; echo "$l base" > a.txt; case $n in f*) ;; *) git init -q -b main; git add -A; git -c user.name=qa -c user.email=qa@example.invalid commit -qm init;; esac; done; ls ~/w4
