#!/bin/bash
# SCRATCH: main's check (regex) against the branch's, on Node, Bun JIT and Bun AOT
set -euo pipefail; B=${BUN:-bun}; S=src/main/runtime/terminal/wait
git show "$MAIN:$S/wait-blocked-check-state.ts" > $S/lab-old-check-state.ts
"$B" build --compile --aot lab/kw/keywords.ts --outfile kw-aot; "$B" build --compile lab/kw/keywords.ts --outfile kw-jit; "$B" build lab/kw/keywords.ts --target node --outfile kw.mjs
node lab/kw/text.mjs text.txt; O=$S/lab-old-check-state.ts
"$B" --version; uname -m
for r in "node kw.mjs" ./kw-jit ./kw-aot; do
  echo "## $r"; $r $O text.txt
  for seed in 11 23; do SEED=$seed $r $O text.txt | grep seed; done
done
rm $S/lab-old-check-state.ts
