# LAB ONLY. bundles.sh <lab dir> <out dir>   in a checkout of the PR's commit; builds base and fix of every bench program.
set -euo pipefail
L=$1; O=$2; F=src/packages/xterm/src/common/buffer/BufferLine.ts; X=; [ "${RUNNER_OS:-}" = Windows ] && X=.exe
cp $F "$O/fix.ts"; git fetch -q --depth=1 origin $BASE; git show $BASE:$F > "$O/base.ts"
git diff --stat $BASE HEAD; [ "$(git diff --name-only $BASE HEAD)" = $F ]
for K in fix base; do
  cp "$O/$K.ts" $F; pnpm xterm build; cp "$L/bench.ts.txt" bench.ts; cp "$L/page.ts.txt" page.ts
  pnpm exec esbuild bench.ts --bundle --platform=node --format=cjs --outfile="$O/node-$K.cjs" --log-level=error
  pnpm exec esbuild page.ts --bundle --platform=browser --format=iife --main-fields=module,main --outfile="$O/page-$K.js" --log-level=error
  A='--conditions=orca-source --define __ORCA_BUN_AOT__=true'
  bun build bench.ts --target=bun $A --outfile "$O/bun-$K.txt" > /dev/null
  bun build bench.ts --compile --minify --trim --aot $A --no-compile-autoload-dotenv --no-compile-autoload-bunfig --no-compile-function-source --outfile "$O/aot-$K$X"
  rm bench.ts page.ts
done
cp "$O/fix.ts" $F; git diff --exit-code HEAD
for P in node-:.cjs page-:.js bun-:.txt; do
  A="$O/${P%%:*}base${P#*:}" B="$O/${P%%:*}fix${P#*:}"
  for W in _combined _extendedAttrs; do
    a=$(grep -oE "$W ?= ?(void 0|undefined)" "$A" | wc -l); b=$(grep -oE "$W ?= ?(void 0|undefined)" "$B" | wc -l); echo "$P $W set to undefined: base $a fix $b"; [ $((b)) = $((a + 1)) ]
  done
done
! cmp -s "$O/aot-base$X" "$O/aot-fix$X"
