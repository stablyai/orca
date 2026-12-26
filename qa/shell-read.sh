#!/bin/bash
# as u: shell-read.sh <dir in home> : what the shells of that project have read so far
for p in $(pgrep -u u -x bash); do case "$(readlink /proc/$p/cwd)" in /home/u/$1/*) echo "$p $(grep rchar /proc/$p/io)";; esac; done
