#!/bin/bash
# rc.sh null|file|restore
cd "$HOME"; [ -d .qa-rc ] || { mkdir .qa-rc; cp -p .bashrc .bash_profile .qa-rc/ 2>/dev/null; }
case "$1" in null) line='exec >/dev/null';; file) line='exec >$HOME/x.out';; *) line=;; esac
if [ -n "$line" ]; then printf '%s\n' "$line" > .bashrc; echo '. ~/.bashrc' > .bash_profile; head -5 .bashrc
else rm -f .bashrc .bash_profile x.out; cp -p .qa-rc/.bash* . 2>/dev/null; echo restored; fi
