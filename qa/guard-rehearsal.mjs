// Rehearsal of the guarded launcher with made-up owner folders on a throwaway runner.
import { spawnSync, spawn } from 'node:child_process'
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const OUT = process.env.QA_OUT_ROUND || process.env.QA_OUT, H = 'C:\\Users\\qaowner', Q = H + '\\qabox', SRC = Q + '\\src', G = Q + '\\guard', SHA = process.env.QA_SHA
const log = (s) => { const l = `${new Date().toISOString().slice(11, 23)} ${s}`; console.log(l); appendFileSync(join(OUT, 'log.txt'), l + '\n') }
const verdict = (n, ok, more = '') => log(`VERDICT ${ok === null ? 'NO RESULT' : ok ? 'PASS' : 'FAIL'} ${n} | ${more}`)
const sh = (c, cwd = SRC, ms = 1200000) => { const t = Date.now(), r = spawnSync('cmd.exe', ['/d', '/s', '/c', `"${c}"`], { cwd, encoding: 'utf8', timeout: ms, maxBuffer: 1e9, windowsVerbatimArguments: true }); appendFileSync(join(OUT, 'build.txt'), `\n### ${c}\n${r.stdout}${r.stderr}`); log(`${c.slice(0, 110)} | exit ${r.status} ${((Date.now() - t) / 1000).toFixed(0)} s`); if (r.status) throw new Error('step failed: ' + c); return r.stdout }
const clean = () => { const e = {}; for (const [k, v] of Object.entries(process.env)) if (!/^(ORCA_|NODE_OPTIONS$|PSModulePath$|WSLENV$|ELECTRON|GITHUB_|ACTIONS_|RUNNER_|QA_)/i.test(k)) e[k] = v; return e }
const NODE = 'C:\\Program Files\\nodejs\\node.exe', launch = (name, seconds, ...more) => [`${G}\\launch.cjs`, `--user-data-dir=${Q}\\runs\\${name}\\ud`, `--sha=${SHA}`, `--seconds=${seconds}`, ...more]
const start = (args, ms) => { const r = spawnSync(NODE, args, { cwd: Q, env: clean(), encoding: 'utf8', timeout: ms, maxBuffer: 1e8 }); log(`launch ${args.slice(1).join(' ')} | exit ${r.status}\n${r.stdout}${r.stderr}`); return r }
const running = () => spawnSync('wsl.exe', ['--list', '--running', '--quiet'], { env: { ...process.env, WSL_UTF8: '1' }, encoding: 'utf8' }).stdout.trim().split(/\s*\n\s*/).filter((x) => /^qa/.test(x))
mkdirSync(OUT, { recursive: true }); const N = /r(\d+)$/.exec(OUT)?.[1] ?? '1'
try {
  for (const d of [SRC, G, H + '\\qaprojects\\Home', H + '\\.claude', H + '\\.codex', H + '\\AppData\\Roaming\\orca']) mkdirSync(d, { recursive: true })
  if (!existsSync(Q + '\\build.log')) {
  sh(`git init -q . && git config core.longpaths true && git config core.autocrlf false && git remote add origin https://github.com/stablyai/orca.git && git fetch -q --depth 1 origin ${SHA} && git checkout -q --detach ${SHA} && git rev-parse HEAD`)
  sh('pnpm install --frozen-lockfile --ignore-scripts'); sh('pnpm rebuild bun'); sh('pnpm run --if-present build:packages'); sh('node config/scripts/native-build/node-addons/ensure-native-runtime.mjs --runtime=electron'); sh('pnpm run build:wsl-guest'); sh('pnpm exec electron-vite build --mode e2e'); writeFileSync(Q + '\\build.log', 'DONE\r\n') }
  cpSync(join(import.meta.dirname, 'guard'), G, { recursive: true }); const inst = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', `${G}\\install-guard.ps1`], { encoding: 'utf8', env: clean() }); log(`install-guard exit ${inst.status} ${inst.stdout}${inst.stderr}`); if (inst.status) throw new Error('install-guard')
  const hold = spawn('wsl.exe', ['-d', 'qarun', '-u', 'root', '--', 'sleep', '600'], { stdio: 'ignore' }); for (let i = 0; i < 30 && !running().includes('qarun'); i++) await new Promise((r) => setTimeout(r, 1000))
  const c0 = start(launch('c0' + N, 180, '--check'), 120000); verdict('a running foreign distro stops the launcher', !running().includes('qarun') ? null : c0.status === 1 && /REFUSED running: .*qarun/.test(c0.stdout)); hold.kill(); spawnSync('wsl.exe', ['--terminate', 'qarun']); spawnSync('wsl.exe', ['--terminate', 'qastop'])
  for (let i = 0; i < 30 && running().length; i++) await new Promise((r) => setTimeout(r, 1000)); log('running now: ' + (running().join() || 'none'))
  const c1 = start(launch('c1' + N, 180, '--check'), 120000); verdict('nothing running: the launcher would start', c1.status === 0 && /CHECK ONLY: would start/.test(c1.stdout) && !existsSync(`${Q}\\runs\\c1${N}`))
  const a = start(launch('a1' + N, 180), 420000); const said = /preflight: (.*)/.exec(a.stdout)?.[1]
  verdict('preflight: every probe refused inside Electron and its child', !!said && !/OPEN|NOT/.test(said), said); verdict('180 s, clean end', a.status === 0 && /ENDED after 180 s as planned; processes of mine left: none/.test(a.stdout)); verdict('no distro started', running().length === 0 && /RUNNING DISTROS \s*$/m.test(a.stdout), running().join())
  // The comparison: a changed HKCU\Environment must fail, a written .claude folder must only be named.
  const b = await new Promise((done) => { let t = ''; const p = spawn(NODE, launch('b1' + N, 30), { cwd: Q, env: clean() }); const on = (d) => { const had = /started pid/.test(t); t += d; if (!had && /started pid/.test(t)) { spawnSync('reg.exe', ['add', 'HKCU\\Environment', '/v', 'QA_REHEARSAL', '/d', '1', '/f']); writeFileSync(H + '\\.claude\\new.txt', 'x') } }; p.stdout.on('data', on); p.stderr.on('data', on); p.on('close', (code) => { log(`launch b1 | exit ${code}\n${t}`); done({ code, t }) }) })
  spawnSync('reg.exe', ['delete', 'HKCU\\Environment', '/v', 'QA_REHEARSAL', '/f']); verdict('a changed owner setting fails the run, a written folder is only named', b.code === 2 && /CHANGED registry Environment\s*$/m.test(b.t) && /\.claude\\new\.txt new/.test(b.t))
} catch (e) { log('CASE THREW ' + e.stack) } finally {
  for (const r of ['a1' + N, 'b1' + N]) if (existsSync(`${Q}\\runs\\${r}`)) for (const f of ['guard.jsonl', 'preflight.jsonl', 'preflight.txt', 'app.log', 'watch.txt', 'shot.png']) if (existsSync(`${Q}\\runs\\${r}\\${f}`)) cpSync(`${Q}\\runs\\${r}\\${f}`, join(OUT, `${r}-${f}`)); if (existsSync(Q + '\\launch.log')) cpSync(Q + '\\launch.log', join(OUT, 'launch.log')) }
