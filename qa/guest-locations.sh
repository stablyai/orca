#!/bin/bash
# as u: guest-locations.sh <dir in home> <project>... | <dir in home> list
H=~/$1; T=/mnt/c/trees-$1; w=$1; shift
if [ "$1" = list ]; then for p in $H/*/; do echo "$(basename $p): $(git -C $p worktree list | awk '{print $1}' | tr '\n' ' ')"; done; exit; fi
for p in "$@"; do mkdir -p $H/$p && cd $H/$p && git init -q -b main && echo "base $p" > a.txt && git add -A && git -c user.name=qa -c user.email=qa@example.invalid commit -qm base; done
for p in has plain; do mkdir -p $T/$p; git -C $H/$p worktree add -q -b old-$p $T/$p/old; done; ls $H
