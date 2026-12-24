#!/bin/bash
# as u: guest-811.sh <dir in home> <dir on C:> : projects with linked worktrees on the Windows drive
G="git -c user.name=qa -c user.email=qa@example.invalid"; H=~/$1; T=/mnt/c/$2; mkdir -p $H/grp $T
for p in cw ok grp/in; do mkdir -p $H/$p && cd $H/$p && git init -q -b main && echo "base $p" > a.txt && git add -A && $G commit -qm base; done
cd $H/cw; for w in $3; do git worktree add -q -b $w $T/$w; done; git worktree list
cd $H/grp/in; for w in $4; do git worktree add -q -b $w $T/$w; done; git worktree list; echo folder > $H/grp/note.txt
