# LAB ONLY. bundles.sh <lab/cells dir> <out dir> <arm>...   in a checkout of the merged PR; one set of bench programs per arm.
set -euo pipefail
L=$1; O=$2; shift 2; X=; PY=$(command -v python3 || command -v python); [ "${RUNNER_OS:-}" = Windows ] && X=.exe
for K in "$@"; do
  $PY "$L/parts.py" "$K"; pnpm xterm build > /dev/null
  cp "$L/bench.ts.txt" bench.ts; cp "$L/page.ts.txt" page.ts; cp "$L/work.ts.txt" work.ts
  pnpm exec esbuild bench.ts --bundle --platform=node --format=cjs --outfile="$O/node-$K.cjs" --log-level=error
  pnpm exec esbuild page.ts --bundle --platform=browser --format=iife --main-fields=module,main --outfile="$O/page-$K.js" --log-level=error
  pnpm exec bun build bench.ts --compile --minify --trim --aot --conditions=orca-source --define __ORCA_BUN_AOT__=true --no-compile-autoload-dotenv --no-compile-autoload-bunfig --no-compile-function-source --outfile "$O/aot-$K$X"
  rm bench.ts page.ts work.ts
done
$PY "$L/parts.py" fix; sha256sum "$O"/node-*.cjs "$O"/page-*.js | awk '{print $1}' | sort | uniq -d | grep . && { echo 'two arms built the same program'; exit 1; } || true
