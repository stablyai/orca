// #90139: does the server's own 60 s lock refresh count as writing? findHungUnpublishedServer of the PR against six processes that hang with it. Only the transport is replaced: the command runs in the throwaway distro through wsl.exe
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
const pr = resolve(process.argv[2]), out = process.env.QA_OUT!, LOG = join(out, 'log.txt'), B = '/home/u/qa-beat', D = 'qarun', CASES = ['node-lock', 'node-watchdog', 'node-blocked', 'bun-lock', 'bun-watchdog', 'bun-blocked']
mkdirSync(out, { recursive: true })
const log = (s: string) => { const l = `${new Date().toISOString().slice(11, 23)} ${s}`; console.log(l); appendFileSync(LOG, l + '\n') }
const env = Object.fromEntries(['SystemRoot', 'PATH', 'Path', 'SystemDrive'].filter((n) => process.env[n]).map((n) => [n, process.env[n]!])); env.WSL_UTF8 = '1'
async function inside(script: string, ms = 60000, user = 'u') { const p = Bun.spawn(['wsl.exe', '-d', D, '-u', user, '--exec', 'sh', '-s'], { stdin: Buffer.from(script), stdout: 'pipe', stderr: 'pipe', env }); const t = setTimeout(() => p.kill(), ms); const [o, e, c] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]); clearTimeout(t); return { o, e, c } }
const raw: { command: string; o: string; e: string; c: number }[] = []
;(globalThis as any).qaExec = async (command: string, options?: { timeoutMs?: number }) => { const r = await inside(command, options?.timeoutMs ?? 30000); raw.push({ command, ...r }); if (r.c !== 0) throw new Error(`exit ${r.c}: ${r.e.slice(0, 300)}`); return r.o }
Bun.plugin({ name: 'transport', setup(b) { b.onResolve({ filter: /^@orca\/process-host/ }, ({ path }) => ({ path: join(pr, 'src/packages/process-host/src', (path.split('/')[2] ?? 'run-process') + '.ts') })); b.onLoad({ filter: /remote-exec-command\.ts$/ }, ({ path }) => { const s = readFileSync(path, 'utf8'), a = 'export async function execCommand('; if (s.split(a).length !== 2) throw new Error('execCommand looks different'); return { loader: 'ts', contents: s.replace(a, 'async function sshExecCommand(') + '\nexport const execCommand = (_conn: unknown, command: string, options?: any): Promise<string> => (globalThis as any).qaExec(command, options)\n' } }) } })
const load = (p: string) => import(join(pr, 'src/main', p))
const { findHungUnpublishedServer } = await load('managed-server/lifecycle/orcad-never-published-server.ts')
const { stopNeverReadyOrcadSlot, readOrcadSlotProcess } = await load('managed-server/activation/orcad-interrupted-start.ts')
const { getRemoteHostPlatform } = await load('ssh/remote-host/ssh-remote-platform.ts')
if (process.argv[3] === 'load') { console.log('loads'); process.exit(0) }
const verdicts: string[] = [], verdict = (what: string, ok: boolean | null, more: unknown) => { const l = `VERDICT ${ok === null ? 'NO RESULT' : ok ? 'PASS' : 'FAIL'} ${what} | ${JSON.stringify(more)}`; verdicts.push(l); log(l) }
const minAge = Number(/const MAY_STILL_START_SECONDS = (\d+)/.exec(readFileSync(join(pr, 'src/main/managed-server/lifecycle/orcad-bun-departure.ts'), 'utf8'))?.[1])
const pin = readFileSync(join(pr, 'src/shared/node-runtime/node-runtime-pin.ts'), 'utf8'), node = /version: '([\d.]+)'/.exec(pin)![1]
log(`sha ${process.env.QA_SHA}, minimum age ${minAge} s, pinned Node ${node}`); if (!(minAge > 0)) throw new Error('SETUP: no minimum age')
const here = '/mnt/' + import.meta.dir[0].toLowerCase() + import.meta.dir.slice(2).replaceAll('\\', '/'), SHA = 'ab'.repeat(32), N = `${B}/runtimes/node-${SHA}/bin/node`
const hold = Bun.spawn(['wsl.exe', '-d', D, '-u', 'u', '--exec', 'sleep', '1500'], { stdout: 'ignore', stderr: 'ignore', env })
const bun = readFileSync(join(pr, 'config/.bun-version'), 'utf8').trim()
const beat = `${here}/beat`, slot = (c: string) => `${B}/${c}/slot`, data = (c: string) => `${B}/${c}/data`
const setup = await inside(`set -e; rm -rf ${B}; mkdir -p ${B}/runtimes; cd ${B}/runtimes
curl -fsSL --retry 3 -O https://nodejs.org/dist/v${node}/node-v${node}-linux-x64.tar.xz; curl -fsSL --retry 3 https://nodejs.org/dist/v${node}/SHASUMS256.txt | grep ' node-v${node}-linux-x64.tar.xz$' | sha256sum -c -; tar -xJf node-v${node}-linux-x64.tar.xz; mv node-v${node}-linux-x64 node-${SHA}; ${N} --version
curl -fsSL --retry 3 -O https://github.com/oven-sh/bun/releases/download/bun-v${bun}/bun-linux-x64.zip; curl -fsSL --retry 3 https://github.com/oven-sh/bun/releases/download/bun-v${bun}/SHASUMS256.txt | grep ' bun-linux-x64.zip$' | sha256sum -c -; python3 -m zipfile -e bun-linux-x64.zip .; chmod 755 bun-linux-x64/bun; bun-linux-x64/bun --version
uname -r; getconf CLK_TCK; nproc; cp ${beat}/idle-server.cjs ${beat}/sample.sh ${B}/; sha256sum ${B}/idle-server.cjs ${B}/sample.sh
for c in ${CASES.join(' ')}; do mkdir -p ${B}/$c/slot ${B}/$c/node ${B}/$c/data; ln -s ../runtimes ${B}/$c/runtimes; echo ${SHA} > ${B}/$c/node/.runtime-node
case $c in node-*) r=${N};; *) r=${B}/runtimes/bun-linux-x64/bun;; esac
env -i HOME=/home/u PATH=/usr/bin:/bin setsid -f sh -c 'echo $$ > "$0"; exec "$@"' ${B}/$c/slot/.orcad-pid $r ${B}/idle-server.cjs \${c#*-} ${B}/$c/data > ${B}/$c/slot/.orcad-readiness 2> ${B}/$c/slot/orcad.log < /dev/null; done
sleep 4; ps -eo pid,ppid,stat,args | grep idle-server | grep -v grep; for c in ${CASES.join(' ')}; do echo "$c fs $(stat -f -c %T ${B}/$c/data) started $(cat ${B}/$c/data/started) pid $(cat ${B}/$c/slot/.orcad-pid)"; ls -A ${B}/$c/data; done`, 240000)
log(`setup exit ${setup.c}\n${setup.o}${setup.e}`); if (setup.c !== 0) throw new Error('SETUP failed')
const host = getRemoteHostPlatform('linux-x64'), options = (c: string) => ({ conn: {}, host, remoteHome: '/home/u', nodePath: N, userDataDir: data(c), bindHost: '127.0.0.1', port: 6768 })
const facts = async () => Object.fromEntries((await inside(`up=$(cut -d. -f1 /proc/uptime); for c in ${CASES.join(' ')}; do p=$(cat ${B}/$c/slot/.orcad-pid); s=$(sed 's/^.*) //' /proc/$p/stat 2>/dev/null | cut -d' ' -f20); echo "$c $p $((up - \${s:-$((up * 100))} / 100)) \${s:-gone} $(stat -c %Y ${B}/$c/data/orcad.lock)"; done; date +%s`)).o.trim().split('\n').slice(0, CASES.length).map((l) => { const [c, pid, age, start, lock] = l.split(' '); return [c, { pid, age: Number(age), start, lock: Number(lock) }] })) as Record<string, { pid: string; age: number; start: string; lock: number }>
let f = await facts(); log('at first ' + JSON.stringify(f)); for (let i = 0; i < 60 && CASES.some((c) => f[c].age < minAge + 2); i++) { await Bun.sleep(3000); f = await facts() } log('before the check ' + JSON.stringify(f)); if (CASES.some((c) => f[c].age < minAge)) throw new Error('SETUP: not old enough or gone')
const samples = CASES.map((c) => inside(`sh ${B}/sample.sh ${f[c].pid}`, 200000))
const answers = Object.fromEntries(await Promise.all(CASES.map(async (c) => { const t = Date.now(); let r: any, err = ''; try { r = await findHungUnpublishedServer(options(c), slot(c), `${B}/${c}/node`, minAge) } catch (e) { err = String(e) } const own = raw.find((x) => x.command.includes(`${slot(c)}/.orcad-pid`)); return [c, { raw: own?.o.trim() ?? null, seconds: Math.round((Date.now() - t) / 1000), err, r }] })))
const lines = await Promise.all(samples), g = await facts(), logs = await inside(`for c in ${CASES.join(' ')}; do echo "$c stdout $(wc -c < ${B}/$c/slot/.orcad-readiness) stderr: $(head -c 400 ${B}/$c/slot/orcad.log)"; done`)
CASES.forEach((c, i) => log(`SAMPLE.SH ${c} exit ${lines[i].c}\n${lines[i].o}${lines[i].e}`)); log('after the check ' + JSON.stringify(g)); log('output of the six\n' + logs.o)
for (const c of CASES) { const moved = g[c].lock - f[c].lock, alive = g[c].start === f[c].start; log(`ANSWER ${c}: ${JSON.stringify(answers[c])}; lock file ${f[c].lock} -> ${g[c].lock}`); verdict(`${c}: the case is valid, alive and the lock file ${c.endsWith('blocked') ? 'stays' : 'moves'}`, alive ? (c.endsWith('blocked') ? moved === 0 : moved > 0) : null, { moved, answer: answers[c].raw, seconds: answers[c].seconds }) }
appendFileSync(LOG, verdicts.join('\n') + '\n'); log('ended ' + JSON.stringify(await inside(`for c in ${CASES.join(' ')}; do kill -9 $(cat ${B}/$c/slot/.orcad-pid); done; sleep 1; pgrep -fc '[i]dle-server' || true`))); hold.kill(); process.exit(verdicts.some((v) => !v.startsWith('VERDICT PASS')) ? 1 : 0)
