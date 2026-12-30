#!/usr/bin/env bash
set -euo pipefail
D=config/scripts/orcad-distribution/server-bundle; list=$D/orcad-aot.order; T=$RUNNER_TEMP
node_build() { node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON $D/build-orcad-bun.mjs --aot "$@"; }
timed() { local n=$1 t=$SECONDS; shift; "$@" > "$T/$n.log" 2>&1 || { tail -40 "$T/$n.log"; exit 1; }; echo "TIME $n $((SECONDS-t))s" | tee -a lists/times.txt; }
mkdir -p lists slots "$HOME/orcad-bench"; pnpm run build:packages
cp "$list" lists/x64.order; cp scratch-bench/main.order lists/main.order
timed build-x64 node_build --out-dir out/orcad-x64
export ORCAD_RECORD_ORDER_SLOT=$PWD/out/orcad-x64
rc=0; timeout --signal=TERM --kill-after=30 25 node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON $D/build-orcad-bun.mjs --aot --record-order > "$T/stopped.log" 2>&1 || rc=$?
cmp "$list" lists/x64.order; echo "STOPPED rc=$rc folders=$(ls "${TMPDIR:-/tmp}" | grep -c orcad-bun-aot-order || true) processes=$(ls -l /proc/[0-9]*/exe 2>/dev/null | grep -c orcad-bun-aot-order || true)" | tee -a lists/times.txt
for i in 1 2; do timed "record-own$i" node_build --record-order; cp "$list" "lists/own$i.order"; cp lists/x64.order "$list"; done
for a in main own1 own2; do cp "lists/$a.order" "$list"; timed "build-$a" node_build --out-dir "out/orcad-$a"; done
arms=(); for a in main x64 own1 own2; do cp -R "out/orcad-$a" "slots/$a"; arms+=("$a=slots/$a"); done
for m in "work work 15" "commands cmd 30"; do read -r part mode rounds <<<"$m"
  env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin HOME="$HOME" /usr/bin/python3 scratch-bench/bench.py --work "$HOME/orcad-bench" --out samples.jsonl --part "$part" --mode "$mode" --rounds "$rounds" --block 5 "${arms[@]}"
done
cp samples.jsonl lists/
