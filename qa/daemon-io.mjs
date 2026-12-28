// #90139: does Orca's own terminal daemon, idle, count as writing? A packaged server started by Orca's normal WSL launch, then Orca quits, so no client is connected. Reads /proc only
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { cases, verdict } from './mv.mjs'
const { log, step, sleep } = q, D = 'qarun', here = dirname(fileURLToPath(import.meta.url))
const inside = (s, ms = 60000) => { const r = spawnSync('wsl.exe', ['-d', D, '-u', 'u', '--exec', 'bash', '-s'], { input: s + '\n', encoding: 'utf8', timeout: ms, windowsHide: true, maxBuffer: 1 << 26 }); return { o: (r.stdout ?? '').replaceAll('\0', ''), e: (r.stderr ?? '').replaceAll('\0', '') + (r.error ? ` [${r.error.code}]` : ''), c: r.status } }
const FACTS = `for f in $(find ~/.orca-remote ~/.orca -name .orcad-pid 2>/dev/null); do echo "SERVERFILE $f $(head -1 $f)"; done
for f in $(find ~ -xdev -name 'daemon-v*.pid' 2>/dev/null); do p=$(grep -oE '"pid": *[0-9]+' $f | grep -oE '[0-9]+' | head -1); [ -n "$p" ] || p=$(grep -oE '^[0-9]+$' $f | head -1); echo "DAEMONFILE $f $p $(stat -f -c %T $f)"; done
for p in $(ls /proc | grep -E '^[0-9]+$'); do x=$(readlink /proc/$p/exe 2>/dev/null) || continue; case "$x" in */.orca*) echo "PROC $(ps -o pid=,ppid=,sid=,etimes=,comm= -p $p | tr -s ' ') $x";; esac; done; echo "HOME fs $(stat -f -c %T ~)"; uname -r; getconf CLK_TCK; ss -tnH state established 2>/dev/null | wc -l`
async function idle() {
  app(); const tag = 'dio' + Date.now().toString(36).slice(-4); await step('start app', () => q.startApp(tag, { ORCA_WSL_MOVE_AUTO: '0', ORCA_E2E_ORCAD_IDLE_TIMEOUT_MS: '1200000' })); await step('settings', q.basics); q.hold(D)
  log('before, nothing of Orca in the home folder: ' + JSON.stringify(inside('ls -A ~ | head -40').o)); await step('add host', () => q.addHost(D), 300); await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); await sleep(8000)
  const f = inside(FACTS); log('processes after Orca quit\n' + f.o + f.e); const server = /SERVERFILE \S+ (\d+)/.exec(f.o)?.[1], many = [...f.o.matchAll(/SERVERFILE \S+ (\d+)/g)].map((m) => m[1]).filter((p) => new RegExp(`PROC +${p} `).test(f.o))
  if (many.length !== 1) return verdict('one packaged server runs with no client', null, { server, many })
  const pid = many[0], exe = new RegExp(`PROC +${pid} .* (/\\S+)`).exec(f.o)[1], s = '/mnt/' + here[0].toLowerCase() + here.slice(2).replaceAll('\\', '/') + '/hung-proc/beat/sample-family.cjs'
  inside(`cp '${s}' ~/sample-family.cjs`); log('sampler ' + inside('sha256sum ~/sample-family.cjs').o); const node = inside(`ls ~/.orca-remote/runtimes/*/bin/node | head -1`).o.trim(); log(`server ${pid} runs ${exe}, sampler runs with ${node}`)
  const r = inside(`'${node}' ~/sample-family.cjs ${pid}`, 420000); writeFileSync(join(q.out, 'sample-family.txt'), r.o + r.e); log(`SAMPLE exit ${r.c}\n${r.o}${r.e}`); const g = inside(FACTS); log('processes after the sampling\n' + g.o + g.e)
  const daemon = [...g.o.matchAll(/DAEMONFILE (\S+) (\d+) (\S+)/g)].map((m) => [m[2], m[3], m[1]]), sum = r.o.split('\n').filter((l) => l.startsWith('SUM ')); for (const [d, fs, file] of daemon) log(`DAEMON pid ${d}, ${file}, ${fs}, in the list: ${sum.some((l) => l.startsWith(`SUM pid=${d} `))}, ${new RegExp(`PROC +${d} .*`).exec(g.o)?.[0] ?? 'not running'}`)
  verdict('measured the idle server and its family', r.c === 0 && sum.length > 0 && new RegExp(`PROC +${pid} `).test(g.o), { server: pid, daemon, sum: sum.length })
  const d = daemon.find(([x]) => sum.some((l) => l.startsWith(`SUM pid=${x} `)))?.[0]; if (!d) return verdict('the check with the real daemon as a child', null, 'the daemon is not in the family')
  const env = Object.fromEntries(['SystemRoot', 'PATH', 'Path', 'SystemDrive', 'QA_OUT'].filter((n) => process.env[n]).map((n) => [n, process.env[n]])), b = spawnSync(join(q.root, 'node_modules', 'bun', 'bin', 'bun.exe'), [join(here, 'hung-proc', 'family.ts'), q.root, d], { encoding: 'utf8', timeout: 900000, windowsHide: true, env: { ...env, QA_OUT: q.out }, maxBuffer: 1 << 26 })
  for (const l of (b.stdout ?? '').matchAll(/VERDICT (PASS|FAIL|NO RESULT) (.*?) \| (.*)/g)) verdict(l[2], l[1] === 'PASS' ? true : l[1] === 'FAIL' ? false : null, l[3]); log(`family.ts exit ${b.status} ${b.error ?? ''} ${(b.stderr ?? '').slice(-1500)}`); if (!/VERDICT/.test(b.stdout ?? '')) verdict('the check with the real daemon as a child', null, 'family.ts gave no verdict') }
export const run = () => cases(['The idle terminal daemon of a real server', idle])
