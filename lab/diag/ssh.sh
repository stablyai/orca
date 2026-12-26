#!/bin/bash
# SCRATCH, disposable CI machine: why does the app's SSH client get refused where ssh works?
set -u; [ -n "${GITHUB_ACTIONS:-}" ] || exit 9; cd "$(git rev-parse --show-toplevel)"
sed '/^case "\$1" in/,$d' lab/mac/checks.sh > lab/mac/functions.sh; set -- none; . lab/mac/functions.sh
up d1; echo "== ssh itself"; ssh -v -i "$LAB/key" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o IdentitiesOnly=yes -o BatchMode=yes d1@127.0.0.1 true 2>&1 | grep -E "Authent|Offering|accepts|continue|version"
cat > "$LAB/try.cjs" <<'J'
const { Client } = require(process.argv[2]), fs = require('fs')
const c = new Client()
c.on('ready', () => { console.log('ssh2 READY'); c.end() }).on('error', (e) => console.log('ssh2 ERROR', e.message))
c.connect({ host: '127.0.0.1', port: 22, username: 'd1', privateKey: fs.readFileSync(process.env.LAB + '/key'), debug: (m) => /auth|USERAUTH|gotiat|ident/i.test(m) && console.log('  ', m.slice(0, 200)) })
J
echo "== ssh2 alone, on Node"; node "$LAB/try.cjs" "$(node -p "require.resolve('ssh2')")"
echo "== environment inside the test runner"
cat > src/main/zz-diag.test.ts <<'J'
import { it } from 'vitest'
import { spawnSync } from 'node:child_process'
it('diag', () => {
  const L = process.env.LAB!
  const sh = (c: string) => { const r = spawnSync('/bin/bash', ['-c', c], { encoding: 'utf8' }); return `${r.stdout}${r.stderr}`.trim().slice(0, 2500) }
  const out = [Object.keys(process.env).filter((k) => !/^(npm_|GITHUB_|RUNNER_|ANDROID|JAVA)/.test(k)).join(' '), sh('ulimit -a'), sh('id; which sudo ssh node'), sh('sudo -n -u d1 id'), sh('env -i /usr/bin/sudo -n -u d1 id'),
    sh(`ssh -i ${L}/key -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o IdentitiesOnly=yes -o BatchMode=yes d1@127.0.0.1 echo ssh inside ok`), sh(`node ${L}/try.cjs "$(node -p "require.resolve('ssh2')")"`)]
  require('node:fs').writeFileSync(`${L}/diag.txt`, out.join('\n--\n'))
}, 60000)
J
node config/scripts/test-runtime/execution-policy/run-vitest.mjs run --config config/vitest.config.ts src/main/zz-diag.test.ts --maxWorkers=1 > "$LAB/v.txt" 2>&1 || tail -30 "$LAB/v.txt"; cat "$LAB/diag.txt"; rm src/main/zz-diag.test.ts
echo "== the app's own connect"; t0=$(date '+%Y-%m-%d %H:%M:%S')
NAME="diag connect" PROFILE=pD CONNECTS=1 run
sudo log show --start "$t0" --style compact --info --debug --predicate 'process BEGINSWITH "sshd"' 2>/dev/null | cut -c1-260 | tail -40
