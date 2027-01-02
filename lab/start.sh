#!/bin/bash
# start.sh: diagnosis, no verdict. Cold daemon start on a disk held to N reads a second: with and without reading ahead, what the starter can see of its child, and today's Bun, 4 s, then Node.
set -uo pipefail; cd "$(dirname "$0")/.."; export W=$PWD; O=$HOME/out P=$(ls $HOME/pkg/*.AppImage); chmod +x $P; mkdir -p $O/s $HOME/.cache/copy; export TMPDIR=/tmp
B=$(lsblk -no PKNAME $(findmnt -no SOURCE /) | head -1); { echo "disk $B"; cat /sys/block/$B/queue/{max_sectors_kb,read_ahead_kb}; uname -a; sha256sum $P; } | tee $O/host.txt
(cd $HOME/.cache/copy && $P --appimage-extract > /dev/null); export PKG=$HOME/.cache/copy/squashfs-root; export ENTRY=$PKG/resources/app.asar.unpacked/out/main/daemon-entry.js
export N=$PKG/resources/node-runtime/bin/node T=$PKG/resources/runtime/bun-aot/orca-runtime; H=$PKG/resources/bin/orca-terminal-host; ls -l $N $T $H || exit 1
cat > /tmp/wrap.sh <<'X'
#!/bin/bash
# The timed program: HOW says what happens before or beside the start.
python3 -I $W/lab/sample.py $$ $SAMPLES &
case $HOW in
  first) python3 -I $W/lab/pre.py $X /tmp/r-$K;; beside) python3 -I $W/lab/pre.py $X /tmp/r-$K & ;; whole) python3 -I $W/lab/pre.py $X all & ;;
  today) s=$(date +%s%3N); $T "$@" & p=$!; sleep 4; kill $p; for i in $(seq 50); do kill -0 $p 2>/dev/null || break; sleep .1; done; kill -9 $p 2>/dev/null; wait $p; echo "gone after $(($(date +%s%3N)-s)) ms" > $SAMPLES.gone; shift 2; exec $N $ENTRY "$@";;
esac
exec $X "$@"
X
chmod +x /tmp/wrap.sh
G=/sys/kernel/tracing; sudo sh -c "echo 65536 > $G/buffer_size_kb; echo 1 > $G/events/filemap/mm_filemap_add_to_page_cache/enable"
for k in node bun; do x=$N; [ $k = bun ] && x=$T; python3 -I lab/forget.py $PKG $x; STARTONLY=1 WAIT=60000 bash lab/run.sh $k $x warm > /dev/null; python3 -I lab/forget.py $PKG $x; sudo sh -c "echo > $G/trace"
  STARTONLY=1 WAIT=60000 bash lab/run.sh $k $x warm > /dev/null; sudo cat $G/trace > /tmp/t; python3 -I lab/ranges.py /tmp/t $x > /tmp/r-$k; cp /tmp/r-$k $O/ranges-$k.txt; awk -v k=$k '{s+=$2-$1} END {print k, NR, "ranges", s/1048576, "MB"}' /tmp/r-$k | tee -a $O/host.txt; done
sudo sh -c "echo 0 > $G/events/filemap/mm_filemap_add_to_page_cache/enable"
one() { # tag round kind how cold|warm limits...
  n=$1-$2-$3-$4; k=$3 how=$4 temp=$5; shift 5; a=(); for p in "$@"; do a+=(-p "${p//DISK//dev/$B}"); done; x=$N; [ $k = bun ] && x=$T
  if [ $temp = cold ]; then python3 -I lab/forget.py $PKG $x > /dev/null; else cat $x $H > /dev/null; fi
  E=$(jq -cn --arg W "$W" --arg N $N --arg T $T --arg X $x --arg K $k --arg HOW $how --arg SAMPLES $O/s/$n.json --arg ENTRY $ENTRY '$ARGS.named')
  sudo systemd-run --scope -q -p IOAccounting=1 "${a[@]}" sudo -u $USER env "HOME=$HOME" "PATH=$PATH" PKG=$PKG ENTRY=$ENTRY "EXTRA=$E" TMPDIR=/tmp STARTONLY=1 WAIT=60000 bash lab/run.sh $k /tmp/wrap.sh $n > /dev/null 2> $O/s/$n.err || echo "FAILED $n $(head -c 300 $O/s/$n.err)"
  python3 -I - $n $O/s/$n.json <<'P' | tee -a $O/rows.txt
import json,os,sys
n,f=sys.argv[1:]
try: d=json.load(open(os.path.expanduser(f'~/.cache/blp/r/{n}/result.json'))); S=json.load(open(f))
except (OSError,ValueError) as e: print(json.dumps({'name':n,'failed':str(e)[:100]})); sys.exit()
S=[s for s in S if s[0]<=d['readyMs']/1000]
def gap(i):
    last,g=0,0
    for a,b in zip(S,S[1:]):
        if b[i]>a[i]: g=max(g,b[0]-last); last=b[0]
    return round(max(g,d['readyMs']/1000-last),2)
print(json.dumps({'name':n,'ready':d['readyMs'],'real':d['real'].split('/')[-1],'gapRead':gap(1),'gapFault':gap(2),'gapCpu':gap(3),'cpuMs':S[-1][3] if S else None,'readMB':round(S[-1][1]/2**20,1) if S else None,'gone':open(f+'.gone').read().strip() if os.path.exists(f+'.gone') else None}))
P
}
disk() { one d$1 $2 $3 $4 cold "IOReadIOPSMax=DISK $1" "IOReadBandwidthMax=DISK 100M"; }
A=('bun plain' 'bun first' 'bun beside' 'bun whole' 'node plain' 'node beside' 'bun today')
for r in 1 2 3 4; do for i in 0 1 2 3 4 5 6; do disk 100 $r ${A[$(((i+r)%7))]}; done; done
for r in 1 2; do for l in 50 25; do disk $l $r bun plain; disk $l $r bun beside; disk $l $r node plain; done; done
for r in 1 2 3 4 5; do for h in 'bun plain' 'bun beside' 'node plain'; do one free $r $h cold; one warm $r $h warm; done; done
for r in 1 2 3; do for k in bun node; do one cpu10 $r $k plain warm CPUQuota=10%; one cpu5 $r $k plain warm CPUQuota=5%; done; done
