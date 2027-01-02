#!/bin/bash
# LOCAL=dir with ranges-bun.txt and ranges-node.txt: no root, so no tracing and no disk limits; only shows that the script itself works. Q=1: one round.
# first.sh: diagnosis, no verdict. Reading the daemon's program before it starts: who waits, how much is read, what it does to a warm start, to the daemon's memory and to another program on a small machine.
set -uo pipefail; cd "$(dirname "$0")/.."; export W=$PWD; O=${O:-$HOME/out} C=${C:-$HOME/.cache/copy} P=$(ls ${PK:-$HOME/pkg}/*.AppImage); chmod +x $P; mkdir -p $O $C; rm -f $O/rows.txt; export TMPDIR=/tmp
B=$(lsblk -no PKNAME $(findmnt -no SOURCE /) | head -1); { echo "disk $B"; cat /sys/block/$B/queue/{max_sectors_kb,read_ahead_kb}; uname -a; sha256sum $P; } | tee $O/host.txt
(cd $C && $P --appimage-extract > /dev/null); export PKG=$C/squashfs-root; export ENTRY=$PKG/resources/app.asar.unpacked/out/main/daemon-entry.js
N=$PKG/resources/node-runtime/bin/node T=$PKG/resources/runtime/bun-aot/orca-runtime; gcc -O2 -o /tmp/ahead lab/ahead.c || exit 1; ls -l $N $T | tee -a $O/host.txt
scope() { if [ -n "${LOCAL:-}" ]; then systemd-run --user --scope -q "$@"; else sudo systemd-run --scope -q "$@"; fi; }; AS=(sudo -u $USER); [ -n "${LOCAL:-}" ] && AS=()
if [ -n "${LOCAL:-}" ]; then for k in node bun; do cp $LOCAL/ranges-$k.txt /tmp/r-$k; done; else
G=/sys/kernel/tracing; sudo sh -c "echo 65536 > $G/buffer_size_kb; echo 1 > $G/events/filemap/mm_filemap_add_to_page_cache/enable"; F=/sys/kernel/debug/fault_around_bytes; fa=$(sudo cat $F)
for k in node bun; do x=$N; [ $k = bun ] && x=$T; cat $x > /dev/null; sudo sh -c "echo 4096 > $F"; NEED=$O/need-$k.json STARTONLY=1 WAIT=60000 bash lab/run.sh $k $x need > /dev/null || echo "FAILED need $k"; sudo sh -c "echo $fa > $F"; sudo chown $USER $O/need-$k.json
  python3 -I lab/hot.py $O/need-$k.json $x 65536 > /tmp/r-$k; cp /tmp/r-$k $O/ranges-$k.txt; awk -v k=$k '{s+=$2-$1} END {print k, NR, "ranges", s/1048576, "MB"}' /tmp/r-$k | tee -a $O/host.txt; done
sudo sh -c "echo 0 > $G/events/filemap/mm_filemap_add_to_page_cache/enable"
fi
one() { # tag round kind how cold|warm limits...
  local n k how temp a p x m w r E; n=$1-$2-$3-$4; k=$3 how=$4 temp=$5; shift 5; a=(); for p in "$@"; do a+=(-p "${p//DISK//dev/$B}"); done; x=$N; [ $k = bun ] && x=$T; m=${how%%.*}; w=${how#*.}; r=; [ "$w" = hot ] && r=/tmp/r-$k
  if [ $temp = cold ]; then python3 -I lab/forget.py $PKG $x > /dev/null; else cat $x $PKG/resources/bin/orca-terminal-host > /dev/null; fi; rm -f /tmp/took
  E=$(jq -cn --arg p $x --arg m $m --arg r "$r" '{AHEAD_PROG:$p,AHEAD_MODE:$m,AHEAD_RANGES:$r,AHEAD_KB:"1024",AHEAD_LOG:"/tmp/took"}')
  scope -p IOAccounting=1 "${a[@]}" "${AS[@]}" env "HOME=$HOME" "PATH=$PATH" PKG=$PKG ENTRY=$ENTRY "EXTRA=$E" PSSWAIT=${PSSWAIT:-} TMPDIR=/tmp STARTONLY=1 WAIT=60000 bash lab/run.sh $k /tmp/ahead $n > /dev/null 2> $O/$n.err || { echo "FAILED $n $(head -c 300 $O/$n.err)"; return; }
  jq -c --arg n $n --arg us "$(cat /tmp/took)" --arg c "$(python3 -I lab/cached.py $x)" '{name:$n,ready:.readyMs,first:.open[0],maj:.faults.maj,pss:.pss,starterMs:(($us|tonumber)/1000),cachedMB:($c|tonumber),real:(.real|split("/")[-1])}' $HOME/.cache/blp/r/$n/result.json | tee -a $O/rows.txt; }
disk() { if [ -n "${LOCAL:-}" ]; then one d$1 $2 $3 $4 cold; else one d$1 $2 $3 $4 cold "IOReadIOPSMax=DISK $1" "IOReadBandwidthMax=DISK 100M"; fi; }
A=('bun none.' 'bun ask.all' 'bun ask.hot' 'bun read.all' 'bun read.hot' 'node none.' 'node ask.all' 'node ask.hot' 'node read.all' 'node read.hot')
for r in $(seq ${Q:-4}); do for i in 0 1 2 3 4 5 6 7 8 9; do disk 100 $r ${A[$(((i+r*3)%10))]}; done; done
for r in $(seq ${Q:-2}); do for h in 'bun none.' 'bun ask.all' 'bun ask.hot' 'bun read.hot' 'node none.' 'node ask.hot'; do disk 25 $r $h; done; done
for r in $(seq ${Q:-10}); do for i in 0 1 2 3 4 5 6 7 8 9; do one warm $r ${A[$(((i+r*3)%10))]} warm; done; done
for r in $(seq ${Q:-5}); do for i in 0 1 2 3 4 5 6 7 8 9; do one free $r ${A[$(((i+r*3)%10))]} cold; done; done
export PSSWAIT=15; for r in $(seq ${Q:-3}); do for h in 'bun none.' 'bun ask.all' 'bun ask.hot' 'node none.' 'node ask.all' 'node ask.hot'; do one pss $r $h cold; done; done; unset PSSWAIT
# 1 GB for everything: 450 MB (some room) or 600 MB (tight) that can't be taken away, a program that uses 300 MB of a file every second, and the daemon.
# Dropped before each round: a cached page counts against the group that read it first.
mkdir -p $C/near; head -c 300M /dev/urandom > $C/near/near.bin
cat > /tmp/small.sh <<'X'
python3 -I -c 'import time; x=bytearray('"$3"'<<20); x[::4096]=b"x"*len(x[::4096]); time.sleep(300)' & a=$!
python3 -I $W/lab/near.py $4 /tmp/near.json & b=$!; sleep 12; date +%s.%N > /tmp/near.t
STARTONLY=1 WAIT=60000 PSSWAIT=10 bash $W/lab/run.sh $1 /tmp/ahead $2 > /dev/null; g=/sys/fs/cgroup$(cut -d: -f3 /proc/self/cgroup); { cat $g/memory.peak; awk '$1=="max"{print $2}' $g/memory.events; } > /tmp/near.peak; kill $a $b
X
for r in $(seq ${Q:-3}); do for pin in 450 600; do for h in 'bun none.' 'bun ask.all' 'bun ask.hot' 'node none.' 'node ask.all' 'node ask.hot'; do set -- $h; k=$1 how=$2; x=$N; [ $k = bun ] && x=$T; n=small$pin-$r-$k-$how; w=; [ "${how#*.}" = hot ] && w=/tmp/r-$k; python3 -I lab/forget.py $C/near > /dev/null; python3 -I lab/forget.py $PKG $x > /dev/null
  E=$(jq -cn --arg p $x --arg m ${how%%.*} --arg r "$w" '{AHEAD_PROG:$p,AHEAD_MODE:$m,AHEAD_RANGES:$r,AHEAD_KB:"1024",AHEAD_LOG:"/tmp/took"}')
  scope -p MemoryMax=1G -p MemorySwapMax=0 "${AS[@]}" env "HOME=$HOME" "PATH=$PATH" W=$W PKG=$PKG ENTRY=$ENTRY "EXTRA=$E" TMPDIR=/tmp bash /tmp/small.sh $k $n $pin $C/near/near.bin 2> $O/$n.err || echo "FAILED $n $(head -c 300 $O/$n.err)"
  python3 -I - $n <<'P' | tee -a $O/rows.txt
import json,os,sys
n=sys.argv[1]; S=json.load(open('/tmp/near.json')); t=float(open('/tmp/near.t').read()); d=json.load(open(os.path.expanduser(f'~/.cache/blp/r/{n}/result.json')))
a=[s for s in S if s[0]<t]; b=[s for s in S if s[0]>=t]
peak,full=open('/tmp/near.peak').read().split()
print(json.dumps({'name':n,'peakMB':int(peak)>>20,'timesFull':int(full),'ready':d['readyMs'],'pss':d['pss'],'neighbour faults before, last 5 passes':a[-1][2]-a[-6][2],'after the start':b[-1][2]-a[-1][2],'longest pass before':max(s[1] for s in a[-5:]),'after':max(s[1] for s in b)}))
P
done; done; done
want=$((10*${Q:-4} + 6*${Q:-2} + 10*${Q:-10} + 10*${Q:-5} + 6*${Q:-3} + 12*${Q:-3})); got=$(jq -r 'select(.ready > 0) | .name' $O/rows.txt | sort -u | wc -l); echo "ROWS $got of $want"; [ $got = $want ]
