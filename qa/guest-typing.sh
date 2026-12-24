#!/bin/bash
# as u: signal <STOP|CONT> | write <path in home> <word> | append <path in home> <word> | show <path in home>
case $1 in
  signal) p=$(ps -eo pid=,args= | grep -E 'orcad' | grep -v -e grep -e guest-typing | awk '{print $1}'); [ -n "$p" ] && kill -$2 $p; [ -z "$p" ] && ps -eo pid=,args= | cut -c1-120; for i in $p; do ps -o pid=,stat=,args= -p $i | cut -c1-120; done;;
  write) echo "$3" > ~/$2;;
  append) echo "$3" >> ~/$2;;
  show) cat ~/$2;;
esac
