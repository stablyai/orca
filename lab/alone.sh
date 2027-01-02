#!/bin/bash
# alone.sh: on a runner. Builds every variant once, then each daemon alone from an empty page cache.
set -uo pipefail; W=$(cd "$(dirname "$0")/.."; pwd); cd $W; L=$HOME/.cache/blp; mkdir -p $L ~/out; D=config/scripts/desktop-build; export TMPDIR=/tmp
python3 lab/patch.py
bash lab/keep.sh $W; mkdir -p $L/rec
KEEP=$L/rec/r ORCAD_BUN_EXECUTABLE=$W/node_modules/bun/bin/bun.exe node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON $D/build-lab.mjs --record-order 2>&1 | grep -E "Recorded|rror"; cp $D/orca-runtime-aot.order $L/release.order; git checkout -q $D/orca-runtime-aot.order; rm $D/build-lab.mjs
EXTRA="{\"BUN_AOT_ORDER_OUT\":\"$L/rec/live.order\",\"LAB_NODROP\":\"1\"}" lab/run.sh bun $L/rec/r rec 2
R=$L/rec; node lab/merge.mjs $W $L/live.order strip $R/live.order $R/r.{daemon,scanner,backend,utility,relay,cli}.order; node lab/merge.mjs $W $L/smalllive.order strip $R/live.order $D/orca-daemon-aot.order
lab/build.sh main big; lab/build.sh release big $L/release.order; lab/build.sh live big $L/live.order; lab/build.sh small small; lab/build.sh smalllive small $L/smalllive.order; cp $L/*.order ~/out/; ls -l $L/*/orca-*runtime
one() { # tag build extra around
  f=$(ls $L/$2/orca-*runtime 2>/dev/null); k=bun; [ $2 = node ] && { f=$PKG/orca-ide; k=node; }
  sync; sudo sh -c "echo 3 > /proc/sys/vm/drop_caches; echo $4 > /sys/kernel/debug/fault_around_bytes"
  EXTRA="$3" lab/run.sh $k $f $1 75 > /dev/null 2> ~/out/$1.err || { echo "FAILED $1"; cat ~/out/$1.err; }; python3 lab/show.py $1; cp -r $L/r/$1 ~/out/; rm -rf ~/out/$1/h
}
sudo mount -t debugfs none /sys/kernel/debug 2>/dev/null; cat /sys/kernel/debug/fault_around_bytes; N='{"LAB_NODROP":"1"}'; S='{"LAB_SPLIT":"16384"}'
V="node:node:{}: main:main:N: release:release:N: live:live:N: small:small:N: smalllive:smalllive:N: live-drop:live:{}: small-drop:small:{}: smalllive-drop:smalllive:{}: small-split:small:S:"
for r in 1 2; do for v in $([ $r = 1 ] && echo $V || echo $V | tr ' ' '\n' | tac); do IFS=: read t b e _ <<< "$v"; [ "$e" = N ] && e=$N; [ "$e" = S ] && e=$S; one $t-$r $b "$e" 65536; done; done
for v in main:main:N live-drop:live:{} small:small:N smalllive-drop:smalllive:{}; do IFS=: read t b e <<< "$v"; [ "$e" = N ] && e=$N; one $t-4k $b "$e" 4096; done
sudo sh -c "echo 65536 > /sys/kernel/debug/fault_around_bytes"
