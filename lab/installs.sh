#!/bin/bash
# installs.sh deb|rpm|appimage ARCH: the released package laid out as its installer does, our builds in place of its runtime
set -uo pipefail; K=$1; W=$(cd "$(dirname "$0")/.."; pwd); cd $W; L=$HOME/.cache/blp; O=$HOME/out; mkdir -p $L $O; export TMPDIR=/tmp SUDO=1 NOPARTS=1; P=$HOME/pkg
python3 lab/patch.py; python3 lab/patch2.py; lab/build.sh main big; lab/build.sh lab big $W/lab/list.order; git checkout -q src; ls -l $L/{main,lab}/orca-runtime || exit 1
case $K in
 deb) sudo dpkg-deb -x $P/*.deb /; R=/opt/Orca; B=$(lsblk -no PKNAME $(findmnt -no SOURCE /) | head -1);;
 rpm) sudo apt-get install -y rpm2cpio btrfs-progs > /dev/null; sudo truncate -s 6G /fedora.img; sudo mkfs.btrfs -q /fedora.img; sudo mkdir -p /fedora; sudo mount -o loop,compress=zstd:1 /fedora.img /fedora; (cd /fedora && rpm2cpio $P/*.rpm | sudo cpio -idm --quiet); R=/fedora/opt/Orca; B=$(basename $(findmnt -no SOURCE /fedora));;
 appimage) mkdir -p $HOME/.cache/copy; (cd $HOME/.cache/copy && chmod +x $P/*.AppImage && $P/*.AppImage --appimage-extract > /dev/null); R=$HOME/.cache/copy/squashfs-root; B=$(lsblk -no PKNAME $(findmnt -no SOURCE /) | head -1);;
esac
T=$R/resources/runtime/bun-aot; ls -ld $T/orca-runtime $R/resources/bin/orca-terminal-host || exit 1
for v in main lab; do sudo install -m 755 $([ $K = appimage ] && echo "-o $USER") $L/$v/orca-runtime $T/orca-runtime-$v; done
{ echo "$K root=$R disk=$B"; findmnt -T $R; ls -l $T; stat -fc '%T %t' $R; cat /sys/block/$B/queue/read_ahead_kb; } | tee $O/layout.txt
export PKG=$R; N=$R/orca-ide; [ $K = appimage ] && { N=$R/resources/node-runtime/bin/node; export ENTRY=$R/resources/app.asar.unpacked/out/main/daemon-entry.js; ls -l $N $ENTRY || exit 1; }
one() { # tag kind exe extra slow
  sync; sudo sh -c 'echo 3 > /proc/sys/vm/drop_caches'; C=(env)
  [ $5 = slow ] && C=(sudo systemd-run --scope -q -p "IOReadIOPSMax=/dev/$B 100" -p IOAccounting=1 sudo -u $USER env "HOME=$HOME" "PATH=$PATH" "PKG=$PKG" "SUDO=1" NOPARTS=1 "TMPDIR=/tmp" ${ENTRY:+"ENTRY=$ENTRY"})
  "${C[@]}" "EXTRA=$4" WARM2=65 REST2=${R2:-} bash lab/run.sh $2 $3 $1 75 > /dev/null 2> $O/$1.err || { echo "FAILED $1"; head -c 800 $O/$1.err; }
  mkdir -p $O/$1; cp $L/r/$1/result.json $O/$1/ 2>/dev/null
  python3 - $1 <<'P'
import json,os,sys
try: d=json.load(open(os.path.expanduser(f'~/out/{sys.argv[1]}/result.json')))
except OSError: sys.exit()
r=d['rest']; print(f"{sys.argv[1]:16} pss {r['pss']} own {r['own']} prog {r['program']} cached {r['cached']} | after pause {d['warmKey2']} ms, after rest {d['firstKey']} ms {d['keyFaults']} open6 {d['open6']} {d['openFaults']} start {d['readyMs']} flood {d['floodMs']}",flush=True)
P
}
for s in fast fast fast slow slow; do i=$((${i:-0}+1)); for v in $(echo node main list early earlydrop | tr ' ' '\n' | { [ $((i%2)) = 0 ] && tac || cat; }); do
  case $v in node) one node-$s-$i node $N '{}' $s;; main) one $v-$s-$i bun $T/orca-runtime-main '{"LAB_NODROP":"1"}' $s;; list) one $v-$s-$i bun $T/orca-runtime-lab '{"LAB_NODROP":"1"}' $s;;
  early) one $v-$s-$i bun $T/orca-runtime-lab '{"LAB_EARLY":"1","LAB_NODROP":"1"}' $s;; *) one $v-$s-$i bun $T/orca-runtime-lab '{"LAB_EARLY":"1"}' $s;; esac; done; done
