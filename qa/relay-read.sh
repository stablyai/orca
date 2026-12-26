#!/bin/bash
# as root: every relay shell of the window, its cat children and its /init parent, and all TCP sockets with their queues; reads only
one() { echo "$1 pid $2 parent $(ps -o ppid= -p $2 | tr -d ' ') since $(ps -o lstart= -p $2) stat $(ps -o stat= -p $2) wchan $(cat /proc/$2/wchan) syscall $(cat /proc/$2/syscall) io $(tr '\n' ' ' < /proc/$2/io)"; ls -l /proc/$2/fd 2>/dev/null | awk 'NR>1{printf "   fd %s %s", $9, $11} END{print ""}'; }
date -u +%T.%3N
for p in $(pgrep -x 'bash|sh'); do [ "$p" = "$$" ] && continue; [ "$(readlink /proc/$p/cwd)" = /mnt/c/Windows ] || continue
  one RELAY $p; echo "   $(tr '\0' ' ' < /proc/$p/cmdline | tr '\n' ' ' | cut -c1-700)"; for c in $(pgrep -P $p); do one "  CHILD $(cat /proc/$c/comm)" $c; done; one "  INIT" $(ps -o ppid= -p $p | tr -d ' '); done
echo SOCKETS; ss -tnpi
