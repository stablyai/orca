#!/bin/bash
# measure.sh ROOT LISTS OS START_ROUNDS
set -uo pipefail; R=$1 T=$2 K=$3 N=$4; L=$R/lab; O=$R/labout; B=$R/labb; X=; [ $K = windows ] && X=.exe; P=python3; [ $K = windows ] && P=python; red=0; C=$R/config/scripts/desktop-build/orca-runtime-aot.order; mkdir -p $O
clean(){ if [ $K = linux ]; then sync; sudo sh -c 'echo 3 > /proc/sys/vm/drop_caches'; elif [ $K = mac ]; then sync; sudo purge; fi; }
( set -e; for v in before after; do cp $T/$v.order $C; cmp $T/$v.order $C; bash $L/build.sh $R $B/$v --smoke; done; git -C $R checkout -q -- $C
  cp -R $B/before $B/copy1; cp -R $B/before $B/copy2; sha256sum $T/*.order $B/*/orca-runtime$X 2>/dev/null || shasum -a 256 $T/*.order $B/*/orca-runtime$X; node $L/hot.mjs $B/*/orca-runtime$X ) 2>&1 | tee $O/builds.txt
[ "$(grep -c 'aotOrder=on' $O/builds.txt)" = 2 ] || exit 1
cmp -s $B/before/orca-runtime$X $B/after/orca-runtime$X && { echo 'both builds are the same'; exit 1; }
V=(before copy1 after copy2)
for r in 0 1 2 3 4; do for i in 0 1 2 3; do v=${V[$(( (i+r)%4 ))]}; o=$O/m-$v-$r; clean
  node $L/roles.mjs $B/$v/orca-runtime$X $o $T/c-test $R > /dev/null || red=1; rm -rf $o/home; done; done
clean; A=(); for v in "${V[@]}"; do A+=($v=$B/$v/orca-runtime$X); cat $B/$v/* > /dev/null; done
node $L/starts.mjs $O $N 0 "${A[@]}" | tee $O/starts.txt || red=1; rm -rf $O/starthome
$P -I $L/judge.py $O $K | tee $O/verdict.txt || red=1; exit $red
