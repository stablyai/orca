#!/bin/bash
# slow-ci.sh: the longer limit for a Bun that is still loading, old and new launch code, on a disk held to N reads a second. Hint, no verdict.
set -uo pipefail; L=$(cd "$(dirname "$0")"; pwd); O=$HOME/out; mkdir -p $O; P=$(ls $HOME/pkg/*.AppImage); chmod +x $P; C=$HOME/copy; mkdir -p $C; (cd $C; $P --appimage-extract > /dev/null); C=$C/squashfs-root
B=$(lsblk -no PKNAME $(findmnt -no SOURCE /) | head -1); { echo "disk $B"; cat /sys/block/$B/queue/max_sectors_kb; uname -a; sha256sum $P; } | tee $O/host.txt
bash $L/slow.sh $C $HOME/h $O/slow.jsonl || true
# The launcher runs on its own Node file, so that it does not warm the one under test.
cp $C/resources/node-runtime/bin/node $HOME/launcher; n=0
# The daemon moves to a scope of its own under the user's service, so that is limited too. 0 lifts it.
limit() { v=; w=; [ $1 = 0 ] || { v="/dev/$B $1" w="/dev/$B 100M"; }; sudo systemctl set-property --runtime user@$(id -u).service "IOReadIOPSMax=$v" "IOReadBandwidthMax=$w"; }
for r in $(seq ${Q:-4}); do for l in 100 50 25; do for b in $([ $((r%2)) = 0 ] && echo old new || echo new old); do
  rm -rf $HOME/h/u-d; mkdir -p $HOME/h/u-d; python3 -I $L/forget.py $C $C/resources/runtime/bun-aot/orca-runtime | tee -a $O/cached.txt; cat $HOME/launcher $L/slow.mjs $HOME/h/$b.mjs > /dev/null; n=$((n+1))
  limit $l; sudo systemd-run --scope -q -p IOAccounting=1 -p "IOReadIOPSMax=/dev/$B $l" -p "IOReadBandwidthMax=/dev/$B 100M" sudo -u $USER env -i PATH=/usr/bin:/bin HOME=$HOME/h/u-d LANG=C.UTF-8 ORCA_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 timeout 150 $HOME/launcher $L/slow.mjs $HOME/h/$b.mjs $HOME/h/u-d $C real | sed "s/^{/{\"test\":\"disk-$l\",\"round\":$r,/" | tee -a $O/disk.jsonl
  limit 0; for p in $(pgrep -f "^$C/resources/bin/orca-terminal-host --listen $HOME/h/"); do kill -9 $p; done; done; done; done
jq -r '[.test,.bundle,.ms,.runs,(.events[0]|tostring)]|@tsv' $O/disk.jsonl | sort
echo "ROWS $(wc -l < $O/disk.jsonl) of $n, local part $(wc -l < $O/slow.jsonl)"; [ $(wc -l < $O/disk.jsonl) = $n ] && [ $(wc -l < $O/slow.jsonl) -ge 61 ] && [ $(jq -r 'select(.test=="disk-25" and .ms < 4000).ms' $O/disk.jsonl | wc -l) = 0 ]
