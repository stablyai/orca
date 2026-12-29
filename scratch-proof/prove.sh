#!/bin/bash
# prove.sh <side> : run each tool with planted live-Orca values, tracing every file lookup, connection and exec
set -uo pipefail
side=$1; out=$PWD/proof/$side; mkdir -p "$out"
P=/tmp/planted-live-orca; rm -rf $P; mkdir -p $P/userdata $P/home
node -e 'const s=require("net").createServer(c=>{require("fs").appendFileSync(process.argv[1],"CONTACT\n");c.end()});s.listen(48123,"127.0.0.1")' "$out/contacts" & L=$!
touch "$out/contacts"; sleep 1
U=$P/userdata
plant=(ORCA_USER_DATA=$U ORCA_USER_DATA_PATH=$U ORCA_AGENT_HOOK_ENDPOINT=$U/agent-hooks/endpoint.env ORCA_AGENT_HOOK_PORT=48123 ORCA_AGENT_HOOK_TOKEN=planted-token ORCA_AGENT_HOOK_ENV=production ORCA_AGENT_HOOK_VERSION=1 ORCA_AGENT_HOOK_TRANSPORT=raw-json-v1 ORCA_PANE_KEY=planted-tab:planted-leaf ORCA_TAB_ID=planted-tab ORCA_TERMINAL_HANDLE=term_planted ORCA_WORKTREE_ID=planted-worktree ORCA_WORKSPACE_ID=planted-worktree ORCA_AGENT_LAUNCH_TOKEN=planted-launch ORCA_CODEX_HOME=$U/codex CODEX_HOME=$U/codex ORCA_CLI_COMMAND=$U/cli/bin/orca ORCA_CLI_BIN_DIR=$U/cli/bin ORCA_RUNTIME_SOURCE_PROFILE_PATH=$U ORCA_CLAUDE_PROFILE_POINTER=$U/claude-profiles/selected-host ORCA_BACKGROUND_LAUNCH=1)
t() {
  local name=$1; shift
  env "${plant[@]}" HOME=$P/home strace -f --seccomp-bpf -qq -v -s 300 -e trace=%file,connect -o "$out/$name.st" "$@" > "$out/$name.log" 2>&1; local rc=$?
  python3 - "$out/$name.st" "$side $name rc=$rc" <<'PY'
import re,sys
touch=conn=0; who=set(); ex=[]; paths=set()
for l in open(sys.argv[1],errors='replace'):
    m=re.match(r'\d+\s+(\w+)\(',l)
    if not m: continue
    k=m.group(1)
    if k in('execve','execveat'):
        if 'planted' in l: ex.append(re.search(r'"([^"]*)"',l).group(1).split('/')[-1])
        continue
    if '48123' in l and k=='connect': conn+=1
    q=re.search(r'"(/tmp/planted-live-orca/userdata[^"]*)"',l)
    if q: touch+=1; paths.add(k+' '+q.group(1))
from collections import Counter
print('PROOF',sys.argv[2],'| folder lookups',touch,'| connects',conn,'| programs given planted values',len(ex),dict(Counter(ex).most_common(8)))
for p in sorted(paths)[:8]: print('PROOF    ',p)
PY
  gzip -f "$out/$name.st"
}
X="xvfb-run --auto-servernum"
t vitest node config/scripts/test-runtime/execution-policy/run-vitest.mjs run --config config/vitest.config.ts src/main/agent-hooks src/main/daemon/shell-readiness src/cli/runtime/profile --maxWorkers=4
node config/scripts/native-build/node-addons/ensure-native-runtime.mjs --runtime=node > /dev/null 2>&1
t electron-vite-build node config/scripts/desktop-build/execution/run-electron-vite-build.mjs --mode e2e
t daemon-boot-smoke node config/scripts/runtime-verification/daemon-lifecycle/daemon-boot-smoke.mjs
t desktop-bun-aot node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON config/scripts/desktop-build/build-desktop-bun-aot-runtime.mjs
t check-changed node config/scripts/preflight/changed-checks/check-changed.mjs --force --base=HEAD~1
pnpm run build:cli > /dev/null 2>&1
node config/scripts/native-build/node-addons/ensure-native-runtime.mjs --runtime=electron > /dev/null 2>&1
SKIP_BUILD=1 t e2e $X node_modules/.bin/playwright test tests/e2e/golden-journeys/golden-agent-tui-launch.spec.ts tests/e2e/golden-journeys/golden-shell-command.spec.ts --config tests/playwright.config.ts --project=electron-headless --workers=1 --reporter=list
echo "PROOF $side contacts on the port: $(wc -l < "$out/contacts") | files created in the folder: $(find $U -mindepth 1 | wc -l) $(find $U -mindepth 1 | head -5 | tr '\n' ' ')"
kill $L
