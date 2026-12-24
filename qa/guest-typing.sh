#!/bin/bash
# as u: signal <STOP|CONT> | write <path in home> <word> | append <path in home> <word> | show <path in home>
case $1 in
  signal) p=$(pgrep -u u -f orcad-server.js | grep -v "^$$\$"); [ -n "$p" ] && kill -$2 $p; echo $(for i in $p; do ps -o pid=,stat= -p $i; done);;
  write) echo "$3" > ~/$2;;
  append) echo "$3" >> ~/$2;;
  show) cat ~/$2;;
esac
