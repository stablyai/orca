#!/bin/bash
# as u: projects with linked worktrees on the Windows drive
G="git -c user.name=qa -c user.email=qa@example.invalid"; mkdir -p ~/w5/grp /mnt/c/trees
for p in cw ok grp/in; do mkdir -p ~/w5/$p && cd ~/w5/$p && git init -q -b main && echo "base $p" > a.txt && git add -A && $G commit -qm base; done
for w in mntwt extwt gonewt inwt; do rm -rf /mnt/c/trees/$w/.git; done; cd ~/w5/cw; for w in mntwt extwt gonewt; do git worktree add -q -b $w /mnt/c/trees/$w; done; git worktree list
cd ~/w5/grp/in; git worktree add -q -b inwt /mnt/c/trees/inwt; git worktree list; echo folder > ~/w5/grp/note.txt
