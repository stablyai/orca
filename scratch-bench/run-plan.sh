#!/usr/bin/env bash
# run-plan.sh calibrate|count : builds, places every build with cp, then measures the committed plan.
set -euo pipefail
stage=$1; list=config/scripts/orcad-distribution/server-bundle/orcad-aot.order
pnpm run build:packages
cp "$list" "$RUNNER_TEMP/fresh.order"; cp scratch-bench/main.order "$RUNNER_TEMP/main.order"; cp scratch-bench/run1.order "$RUNNER_TEMP/run1.order"
lists="main fresh"; [ "$stage" = count ] || lists="main run1 fresh"
for l in $lists; do
  cp "$RUNNER_TEMP/$l.order" "$list"
  node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON config/scripts/orcad-distribution/server-bundle/build-orcad-bun.mjs --aot --out-dir "out/orcad-$l" > "$RUNNER_TEMP/build-$l.log" 2>&1 || { tail -40 "$RUNNER_TEMP/build-$l.log"; exit 1; }
  tail -1 "$RUNNER_TEMP/build-$l.log" | tee "$RUNNER_TEMP/last"; grep -q 'aot=on, aotOrder=on' "$RUNNER_TEMP/last"
done
[ "$(cat out/orcad-*/.build-hash | sort -u | wc -l)" -eq "$(wc -w <<<"$lists")" ]
mkdir -p "$HOME/orcad-bench" slots
for part in $(jq -r --arg s "$stage" '.[$s].parts|keys_unsorted[]' scratch-bench/plan.json); do
  arms=()
  for arm in $(jq -r --arg s "$stage" --arg p "$part" '.[$s].parts[$p].arms[]' scratch-bench/plan.json); do
    case $arm in run1|fresh) from=$arm ;; *) from=main ;; esac
    if [ "$arm" = built ]; then arms+=("built=out/orcad-main"); continue; fi
    [ -d "slots/$arm" ] || cp -R "out/orcad-$from" "slots/$arm"
    arms+=("$arm=slots/$arm")
  done
  read -r mode rounds block < <(jq -r --arg s "$stage" --arg p "$part" '.[$s].parts[$p]|"\(.mode) \(.rounds) \(.block)"' scratch-bench/plan.json)
  env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin HOME="$HOME" "$(command -v python3)" scratch-bench/bench.py --work "$HOME/orcad-bench" --out samples.jsonl --part "$part" --mode "$mode" --rounds "$rounds" --block "$block" "${arms[@]}"
  date
done
if grep '"ok": false' samples.jsonl | head -3; then echo 'failed samples, the judge will refuse'; fi
