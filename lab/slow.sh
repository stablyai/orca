#!/bin/bash
# slow.sh: RULE-app.md part 3. The daemon from an extracted AppImage whose files are not in memory, on a disk held to N reads a second.
set -uo pipefail; cd "$(dirname "$0")/.."; W=$PWD O=$HOME/out P=$HOME/pkg; mkdir -p $O $HOME/.cache/copy; export TMPDIR=/tmp
(cd $HOME/.cache/copy && chmod +x $P/*.AppImage && $P/*.AppImage --appimage-extract > /dev/null); R=$HOME/.cache/copy/squashfs-root
B=$(lsblk -no PKNAME $(findmnt -no SOURCE /) | head -1); export PKG=$R ENTRY=$R/resources/app.asar.unpacked/out/main/daemon-entry.js STARTONLY=1 WAIT=60000
N=$R/resources/node-runtime/bin/node T=$R/resources/runtime/bun-aot/orca-runtime H=$R/resources/bin/orca-terminal-host
ls -l $N $T $H $ENTRY || exit 1; { sha256sum $N $T $H; echo "disk $B"; cat /sys/block/$B/queue/read_ahead_kb; uname -a; } | tee $O/layout.txt
one() { # reads round arm
  k=${3%2}; [ $k = node ] && x=$N || x=$T; n=$1-$2-$3
  left=$(python3 -I lab/forget.py $R $x $H)
  sudo systemd-run --scope -q -p "IOReadIOPSMax=/dev/$B $1" -p IOAccounting=1 sudo -u $USER env "HOME=$HOME" "PATH=$PATH" "PKG=$PKG" "ENTRY=$ENTRY" TMPDIR=/tmp STARTONLY=1 WAIT=60000 bash lab/run.sh $k $x $n > /dev/null 2> $O/$n.err || { echo "FAILED $n"; head -c 800 $O/$n.err; }
  python3 -I - $n "$left" <<'P' | tee -a $O/rows.txt
import json,os,sys
n,left=sys.argv[1:]
try: d=json.load(open(os.path.expanduser(f'~/.cache/blp/r/{n}/result.json')))
except OSError: print(json.dumps({'name':n,'failed':True,'left':left})); sys.exit()
print(json.dumps({'name':n,'ready':d['readyMs'],'open':d['open'][0],'major':d['faults']['maj'],'left':left,'real':d['real'].split('/')[-1],'err':d['err'][:200]}))
P
}
bash lab/run.sh node $N warm > /dev/null; bash lab/run.sh bun $T warm > /dev/null
A=(node bun node2 bun2)
for r in 1 2 3 4 5 6 7 8; do for i in 0 1 2 3; do one 100 $r ${A[$(((i+r)%4))]}; done; done
for r in 1 2 3 4; do for i in 0 1 2 3; do one 300 $r ${A[$(((i+r)%4))]}; done; done
python3 -I lab/judge-slow.py $O/rows.txt | tee $O/verdict.txt
