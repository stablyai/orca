#!/bin/bash
# as u: guest-mv.sh <dir in home> <project>... : small git repos; names starting with "f" are plain folders
G="git -c user.name=qa -c user.email=qa@example.invalid"; w=$1; shift
for p in "$@"; do mkdir -p ~/$w/$p && cd ~/$w/$p || exit 1; echo "base $p" > a.txt; case $p in f*) ;; *) git init -q -b main; git add -A; $G commit -qm base;; esac; done; ls ~/$w
