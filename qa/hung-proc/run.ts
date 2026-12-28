// #89469: findHungUnpublishedServer of the PR against a real Linux /proc. Only the transport is replaced: the command runs in the throwaway distro through wsl.exe
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
const pr = resolve(process.argv[2]), out = process.env.QA_OUT!, LOG = join(out, 'log.txt'), B = '/home/u/qa-hung', D = 'qarun', CASES = ['idle', 'light', 'parent', 'orphan', 'paused', 'ready', 'sleep', 'six', 'disk', 'young'], LATE = 'young'
mkdirSync(out, { recursive: true })
const log = (s: string) => { const l = `${new Date().toISOString().slice(11, 23)} ${s}`; console.log(l); appendFileSync(LOG, l + '\n') }
const env = Object.fromEntries(['SystemRoot', 'PATH', 'Path', 'SystemDrive'].filter((n) => process.env[n]).map((n) => [n, process.env[n]!])); env.WSL_UTF8 = '1'
async function inside(script: string, ms = 60000) { const p = Bun.spawn(['wsl.exe', '-d', D, '-u', 'u', '--exec', 'sh', '-s'], { stdin: Buffer.from(script), stdout: 'pipe', stderr: 'pipe', env }); const t = setTimeout(() => p.kill(), ms); const [o, e, c] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]); clearTimeout(t); return { o, e, c } }
const raw: { command: string; o: string; e: string; c: number }[] = []
;(globalThis as any).qaExec = async (command: string, options?: { timeoutMs?: number }) => { const r = await inside(command, options?.timeoutMs ?? 30000); raw.push({ command, ...r }); if (r.c !== 0) throw new Error(`exit ${r.c}: ${r.e.slice(0, 300)}`); return r.o }
Bun.plugin({ name: 'transport', setup(b) { b.onResolve({ filter: /^@orca\/process-host/ }, ({ path }) => ({ path: join(pr, 'src/packages/process-host/src', (path.split('/')[2] ?? 'run-process') + '.ts') })); b.onLoad({ filter: /remote-exec-command\.ts$/ }, ({ path }) => { const s = readFileSync(path, 'utf8'), a = 'export async function execCommand('; if (s.split(a).length !== 2) throw new Error('execCommand looks different'); return { loader: 'ts', contents: s.replace(a, 'async function sshExecCommand(') + '\nexport const execCommand = (_conn: unknown, command: string, options?: any): Promise<string> => (globalThis as any).qaExec(command, options)\n' } }) } })
const load = (p: string) => import(join(pr, 'src/main', p))
const { findHungUnpublishedServer } = await load('managed-server/lifecycle/orcad-never-published-server.ts')
const { stopNeverReadyOrcadSlot, readOrcadSlotProcess } = await load('managed-server/activation/orcad-interrupted-start.ts')
const { getRemoteHostPlatform } = await load('ssh/remote-host/ssh-remote-platform.ts')
if (process.argv[3] === 'load') { let sent = ''; (globalThis as any).qaExec = async (c: string) => { sent = c; return 'OTHER' }; await findHungUnpublishedServer({ conn: {}, host: getRemoteHostPlatform('linux-x64') }, '/s', '/n', 180); const text = /"\$orcad_runtime" -e '([\s\S]+?;)' '\/s\//.exec(sent)?.[1].replaceAll("'\\''", "'") ?? ''; if (process.argv[4]) await Bun.write(process.argv[4], text); console.log('script', text.length, new Bun.CryptoHasher('sha256').update(text).digest('hex')); console.log('loads', typeof findHungUnpublishedServer, typeof stopNeverReadyOrcadSlot, typeof readOrcadSlotProcess, JSON.stringify(getRemoteHostPlatform('linux-x64'))); process.exit(0) }

const verdicts: string[] = [], verdict = (what: string, ok: boolean | null, more: unknown) => { const l = `VERDICT ${ok === null ? 'NO RESULT' : ok ? 'PASS' : 'FAIL'} ${what} | ${JSON.stringify(more)}`; verdicts.push(l); log(l) }
const minAge = Number(/const MAY_STILL_START_SECONDS = (\d+)/.exec(readFileSync(join(pr, 'src/main/managed-server/lifecycle/orcad-bun-departure.ts'), 'utf8'))?.[1])
const pin = readFileSync(join(pr, 'src/shared/node-runtime/node-runtime-pin.ts'), 'utf8'), node = /version: '([\d.]+)'/.exec(pin)![1]
log(`sha ${process.env.QA_SHA}, minimum age ${minAge} s, pinned Node ${node}`); if (!(minAge > 0)) throw new Error('SETUP: no minimum age')
const here = '/mnt/' + import.meta.dir[0].toLowerCase() + import.meta.dir.slice(2).replaceAll('\\', '/'), SHA = 'ab'.repeat(32), N = `${B}/runtimes/node-${SHA}/bin/node`
const hold = Bun.spawn(['wsl.exe', '-d', D, '-u', 'u', '--exec', 'sleep', '1500'], { stdout: 'ignore', stderr: 'ignore', env })
const launch = `case $c in sleep) set -- sleep 100000;; disk) set -- sh -c 'while :; do dd if=/dev/zero of=${B}/disk/data bs=1M count=1 oflag=direct 2>/dev/null; sleep 1; done';; *) set -- ${N} ${B}/$c/slot/orcad.js --json --bind 127.0.0.1 --port 6768;; esac; QA_ROLE=$c setsid -f sh -c 'echo $$ > "$0"; exec "$@"' ${B}/$c/slot/.orcad-pid "$@" > ${B}/$c/slot/.orcad-readiness 2>> ${B}/$c/slot/orcad.log < /dev/null`
const setup = await inside(`set -e; rm -rf ${B}; mkdir -p ${B}/runtimes; cd ${B}/runtimes
curl -fsSL --retry 3 -O https://nodejs.org/dist/v${node}/node-v${node}-linux-x64.tar.xz; curl -fsSL --retry 3 https://nodejs.org/dist/v${node}/SHASUMS256.txt | grep ' node-v${node}-linux-x64.tar.xz$' | sha256sum -c -; tar -xJf node-v${node}-linux-x64.tar.xz; mv node-v${node}-linux-x64 node-${SHA}; ${N} --version; uname -r; getconf CLK_TCK; nproc
for c in ${CASES.join(' ')}; do mkdir -p ${B}/$c/slot ${B}/$c/node; ln -s ../runtimes ${B}/$c/runtimes; echo ${SHA} > ${B}/$c/node/.runtime-node; cp ${here}/orcad.js ${B}/$c/slot/orcad.js; : > ${B}/$c/slot/.orcad-readiness
if [ $c != ${LATE} ]; then ${launch}; fi; done
sleep 2; ps -eo pid,ppid,stat,args | grep qa-hung | grep -v grep`, 240000)
log(`setup exit ${setup.c}\n${setup.o}${setup.e}`); if (setup.c !== 0) throw new Error('SETUP failed')
const host = getRemoteHostPlatform('linux-x64'), slot = (c: string) => `${B}/${c}/slot`
const options = (c: string) => ({ conn: {}, host, remoteHome: '/home/u', nodePath: N, userDataDir: `${B}/${c}/data`, bindHost: '127.0.0.1', port: 6768 })
const facts = async () => Object.fromEntries((await inside(`up=$(cut -d. -f1 /proc/uptime); for c in ${CASES.join(' ')}; do p=$(cat ${B}/$c/slot/.orcad-pid 2>/dev/null || echo 0); s=$(sed 's/^.*) //' /proc/$p/stat 2>/dev/null); echo "$c $p $up $s"; done`)).o.trim().split('\n').map((l) => { const [c, pid, u, ...s] = l.split(' '); return [c, { pid, state: s[0], start: s[19], age: s[19] ? Number(u) - Number(s[19]) / 100 : null }] })) as Record<string, { pid: string; state?: string; start?: string; age: number | null }>
let f = await facts(); for (let i = 0; i < 60 && CASES.some((c) => c !== LATE && (f[c].age ?? 0) < minAge + 5); i++) { await Bun.sleep(5000); f = await facts() }
log('stop the paused one ' + JSON.stringify(await inside(`kill -STOP $(cat ${slot('paused')}/.orcad-pid)`))); log('start the young one ' + JSON.stringify(await inside(`c=${LATE}; ${launch}; sleep 1`))); f = await facts(); log('before the check ' + JSON.stringify(f))
const old = CASES.every((c) => c === LATE ? (f[c].age ?? 999) < 60 : (f[c].age ?? 0) >= minAge) && f.paused.state === 'T'; if (!old) throw new Error('SETUP: not old enough or gone')

const samples = Bun.spawn(['wsl.exe', '-d', D, '-u', 'u', '--exec', N, `${here}/sample.cjs`, ...CASES], { stdout: 'pipe', stderr: 'pipe', env }), sampled = new Response(samples.stdout).text()
await inside(`touch ${B}/go`); const t0 = Date.now()
const ready = Bun.sleep(60000).then(() => inside(`printf '%s\\n' '{"type":"orca_server_ready","boundEndpoint":"ws://127.0.0.1:6801","health":{"pid":'$(cat ${slot('ready')}/.orcad-pid)'}}' >> ${slot('ready')}/.orcad-readiness; cat ${slot('ready')}/.orcad-readiness`)).then((r) => log(`ready line written ${Math.round((Date.now() - t0) / 1000)} s after the start: ${r.o.trim()}`))
const answers = Object.fromEntries(await Promise.all(CASES.map(async (c) => { const t = Date.now(); let r: any, err = ''; try { r = await findHungUnpublishedServer(options(c), slot(c), `${B}/${c}/node`, minAge) } catch (e) { err = String(e) } const own = raw.find((x) => x.command.includes(`${slot(c)}/.orcad-pid`)); const a = { r, err, raw: own?.o.trim() ?? null, seconds: Math.round((Date.now() - t) / 1000) }; log(`ANSWER ${c} after ${a.seconds} s: raw ${JSON.stringify(own?.o)} stderr ${JSON.stringify(own?.e.slice(0, 300))} exit ${own?.c} ${err} -> ${JSON.stringify(r)}`); return [c, a] })))
await ready; log('own count, ticks as own+reaped children\n' + await sampled); const g = await facts(); log('after the check ' + JSON.stringify(g))
const same = (c: string) => g[c].start === f[c].start, said = (c: string) => answers[c].raw
verdict('1 idle process: HUNG pid start', same('idle') ? said('idle') === `HUNG ${f.idle.pid} ${f.idle.start}` && answers.idle.r?.pid === Number(f.idle.pid) && answers.idle.r?.startedAt === f.idle.start : null, answers.idle)
for (const [c, t] of [['light', '2 process using about 5% CPU'], ['parent', '3 idle parent whose child works'], ['orphan', '4 helper with 6 s CPU gone after 15 s, then the main process works lightly'], ['paused', '5 paused (SIGSTOP)'], ['ready', '6 ready line written halfway'], ['six', '10 process using 60 ms per second'], ['young', '11 younger than the minimum age']]) verdict(`${t}: OTHER`, same(c) ? said(c) === 'OTHER' && answers[c].r === null : null, answers[c])

verdict('9 idle `sleep`: HUNG pid start', same('sleep') ? said('sleep') === `HUNG ${f.sleep.pid} ${f.sleep.start}` : null, answers.sleep)
log(`LOOK 12 slow disk writes: ${JSON.stringify(answers.disk)}`)
const read: Record<string, unknown> = {}; for (const c of CASES) read[c] = await readOrcadSlotProcess(options(c), slot(c)).catch((e: unknown) => String(e)); log('readOrcadSlotProcess ' + JSON.stringify(read))
verdict('7 the start time is the one the slot code reads for the same process', answers.idle.r ? JSON.stringify(read.idle) === JSON.stringify(answers.idle.r) : null, { check: answers.idle.r, slot: read.idle, proc: f.idle.start })
if (answers.idle.r) {
  const from = raw.length, wrong = await stopNeverReadyOrcadSlot(options('idle'), slot('idle'), { ...answers.idle.r, startedAt: String(Number(answers.idle.r.startedAt) + 1) }), kept = (await facts()).idle
  verdict('8 stopNeverReadyOrcadSlot with another start time leaves it alone', wrong === 'unknown' && kept.start === f.idle.start, { wrong, raw: raw.slice(from).map((x) => x.o) })
  const at = raw.length, stopped = await stopNeverReadyOrcadSlot(options('idle'), slot('idle'), answers.idle.r), end = await facts(); verdict('8 stopNeverReadyOrcadSlot with the found start time stops only it', stopped === 'stopped' && !end.idle.start && CASES.slice(1).every((c) => end[c].start === f[c].start), { stopped, raw: raw.slice(at).map((x) => x.o), end }) }
log('NOT RUN a real Bun server: this PR\'s builds hold no such artifact'); appendFileSync(LOG, verdicts.join('\n') + '\n')
await inside(`for c in ${CASES.join(' ')}; do p=$(cat ${B}/$c/slot/.orcad-pid); kill -9 $p 2>/dev/null; done; pkill -9 -f ${B} || true`); hold.kill(); process.exit(verdicts.some((v) => !v.startsWith('VERDICT PASS')) ? 1 : 0)
