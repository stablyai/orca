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
        if 'ORCA_USER_DATA=/tmp/planted' in l and '= -1' not in l: ex.append(re.search(r'"([^"]*)"',l).group(1).split('/')[-1])
        continue
    if '48123' in l and k=='connect': conn+=1
    q=re.search(r'"(/tmp/planted-live-orca/userdata[^"]*)"',l)
    if q: touch+=1; paths.add(k+' '+q.group(1))
from collections import Counter
all_=[re.search(r'execve\("([^"]*)"',l).group(1).split('/')[-1] for l in open(sys.argv[1],errors='replace') if 'execve("' in l and '= -1' not in l]
print('PROOF allprogs',Counter(all_).most_common(10))
print('PROOF',sys.argv[2],'| folder lookups',touch,'| connects',conn,'| programs given planted values',len(ex),dict(Counter(ex).most_common(8)))
for p in sorted(paths)[:8]: print('PROOF    ',p)
PY
  gzip -f "$out/$name.st"
}
X="xvfb-run --auto-servernum"
node node_modules/bun/install.js || true
export PATH=$PWD/node_modules/.bin:$PATH; bun --version
t desktop-bun-aot node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON config/scripts/desktop-build/build-desktop-bun-aot-runtime.mjs --smoke
t orcad-bun node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON config/scripts/orcad-distribution/server-bundle/build-orcad-bun.mjs --aot --smoke
tail -5 "$out/orcad-bun.log"
tail -3 "$out/desktop-bun-aot.log"
echo "PROOF $side contacts on the port: $(wc -l < "$out/contacts") | files created in the folder: $(find $U -mindepth 1 | wc -l) $(find $U -mindepth 1 | head -5 | tr '\n' ' ')"
kill $L
