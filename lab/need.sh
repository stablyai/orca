#!/bin/bash
# need.sh: diagnosis, no verdict. Why a cold Bun start reads 22 MB of the compiled program, and whether a start-order list of the daemon alone makes it less.
set -uo pipefail; cd "$(dirname "$0")/.."; W=$PWD; O=$HOME/out P=$(ls $HOME/pkg/*.AppImage); chmod +x $P; mkdir -p $O $HOME/.cache/copy $HOME/bin3; export TMPDIR=/tmp
B=$(lsblk -no PKNAME $(findmnt -no SOURCE /) | head -1); sudo apt-get install -y strace > /dev/null 2>&1; { echo "disk $B"; uname -a; sha256sum $P; } | tee $O/host.txt
(cd $HOME/.cache/copy && $P --appimage-extract > /dev/null); export PKG=$HOME/.cache/copy/squashfs-root; export ENTRY=$PKG/resources/app.asar.unpacked/out/main/daemon-entry.js N=$PKG/resources/node-runtime/bin/node
cp $PKG/resources/runtime/bun-aot/orca-runtime $HOME/bin3/shipped
for k in all daemon; do bash lab/build.sh o-$k big $W/lab/$k.order 2>&1 | tee -a $O/host.txt; cp $HOME/.cache/blp/o-$k/orca-runtime $HOME/bin3/$k || echo "FAILED build $k"; done; cp $N $HOME/bin3/node; ls -l $HOME/bin3 | tee -a $O/host.txt
G=/sys/kernel/tracing; sudo sh -c "echo 65536 > $G/buffer_size_kb; echo 1 > $G/events/filemap/mm_filemap_add_to_page_cache/enable"; F=/sys/kernel/debug/fault_around_bytes; fa=$(sudo cat $F)
kind() { [ $1 = node ] && echo node || echo bun; }
for v in shipped all daemon node; do x=$HOME/bin3/$v; cat $x > /dev/null
  sudo sh -c "echo 4096 > $F"; NEED=$O/need-$v.json STARTONLY=1 WAIT=60000 bash lab/run.sh $(kind $v) $x need > /dev/null || echo "FAILED need $v"; sudo sh -c "echo $fa > $F"; sudo chown $USER $O/need-$v.json
  s=-; if [ $v != node ]; then s=$O/strace-$v.txt; mkdir -p /tmp/h; env -i HOME=/tmp/h PATH=/usr/bin:/bin ORCA_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 ORCA_DAEMON_ENTRY_LOAD_CHECK=1 strace -f -e trace=madvise -o $s $x --orca-internal-child daemon-entry < /dev/null > /dev/null 2>&1; fi
  python3 -I lab/forget.py $PKG $x; python3 -I lab/forget.py $HOME/bin3 $x; sudo sh -c "echo > $G/trace"; STARTONLY=1 WAIT=60000 bash lab/run.sh $(kind $v) $x need > /dev/null || echo "FAILED cold $v"; sudo cat $G/trace > /tmp/t
  { echo "== $v"; python3 -I lab/need.py $x $O/need-$v.json /tmp/t $s; } 2>&1 | tee -a $O/need.txt; done
sudo sh -c "echo 0 > $G/events/filemap/mm_filemap_add_to_page_cache/enable"
one() { # round variant extra
  n=$1-$2; v=${2%-*}; x=$HOME/bin3/$v; python3 -I lab/forget.py $PKG $x > /dev/null; python3 -I lab/forget.py $HOME/bin3 $x > /dev/null
  sudo systemd-run --scope -q -p IOAccounting=1 -p "IOReadIOPSMax=/dev/$B 100" -p "IOReadBandwidthMax=/dev/$B 100M" sudo -u $USER env "HOME=$HOME" "PATH=$PATH" PKG=$PKG ENTRY=$ENTRY "EXTRA=$3" TMPDIR=/tmp STARTONLY=1 WAIT=60000 bash lab/run.sh $(kind $v) $x $n > /dev/null 2> $O/$n.err || echo "FAILED $n $(head -c 300 $O/$n.err)"
  echo "$n $(jq -c '{ready:.readyMs,maj:.faults.maj,real}' $HOME/.cache/blp/r/$n/result.json)" | tee -a $O/rows.txt; }
V=(shipped all daemon node shipped-noahead daemon-noahead)
for r in 1 2 3 4; do for i in 0 1 2 3 4 5; do v=${V[$(((i+r)%6))]}; e='{}'; [[ $v = *-noahead ]] && e='{"BUN_FEATURE_FLAG_DISABLE_STANDALONE_MADVISE":"1"}'; one $r $v "$e"; done; done
