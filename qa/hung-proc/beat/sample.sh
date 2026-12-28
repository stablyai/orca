#!/bin/sh
# sample.sh <pid>: one line per 5 s for 125 s, from process age 180 s. Linux only, reads /proc only.
pid=$1
hz=$(getconf CLK_TCK)
age() { up=$(cut -d. -f1 /proc/uptime); st=$(sed 's/.*) //' "/proc/$pid/stat" | cut -d' ' -f20); echo $((up - st / hz)); }
while [ "$(age)" -lt 180 ]; do sleep 1; done
i=0
while [ $i -le 25 ]; do
  io=$(awk '/^(wchar|write_bytes|syscw|rchar|syscr):/{printf "%s%s ", $1, $2}' "/proc/$pid/io") || exit 1
  cpu=$(sed 's/.*) //' "/proc/$pid/stat" | awk '{print $12+$13}')
  states=$(for t in /proc/"$pid"/task/*/stat; do sed 's/.*) //' "$t" | cut -c1; done | sort | uniq -c | tr -s ' \n' ' ')
  echo "look=$i age=$(age) ${io}cpu=$cpu threads=$states"
  i=$((i + 1)); sleep 5
done
