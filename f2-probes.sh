#!/usr/bin/env bash
set +e
T=src/main/native-chat/agent-session-wire/host/testing
FILES="$T/structured-agent-session-opening-replacement.test.ts $T/structured-agent-session-opening-notice.test.ts"
for i in 1 2 3 4 5 6; do
  echo "== LOOP $i"
  pnpm exec vitest run --config config/vitest.config.ts $FILES 2>&1 | grep -E "^ +(✓|×) [a-zA-Z]|Tests "
done
for r in waiting ignored no_e1 e1_waiting e1_card claim eager command close; do
  python3 f2-reverts.py $r || { echo "== REVERT $r did not apply"; continue; }
  echo "== REVERT $r"
  pnpm exec vitest run --config config/vitest.config.ts $FILES 2>&1 | grep -E "^ +× [a-zA-Z]|Tests "
  git checkout -- src
done
exit 0
