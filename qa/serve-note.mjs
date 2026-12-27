// #87530: a real `orca serve` on Windows names WSL projects at start and in `orca status`, and starts no distro. Each profile is made by the app first, both servers run on it
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { cases, verdict } from './mv.mjs'
import { OFF } from './no-node.mjs'
import { editDomain } from './session-edit.mjs'
const { log, js, sleep, step } = q, D = 'qarun', J = (x, n = 1500) => (typeof x === 'string' ? x : JSON.stringify(x) ?? 'undefined').slice(0, n), up = () => q.running().split(',').includes(D)
const IN = /This server has projects inside a WSL distro/, MOVED = /The Orca app moved some projects to a WSL host/
const inside = (s) => q.wsl('-d', D, '-u', 'u', '--', 'bash', '-c', s)
/** a short allow list; the profile is the app's */
function env(tag, more) { const h = join(q.dataDir(tag), '..', '..'), e = {}; for (const k of ['SystemRoot', 'windir', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'ProgramFiles', 'ProgramData', 'SystemDrive', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'USERNAME', 'Path', 'PATH']) if (process.env[k]) e[k] = process.env[k]; const file = q.stateFiles(tag).find((f) => /orca-dev/.test(f)), data = file.slice(0, file.indexOf('orca-dev') + 8); return { ...e, USERPROFILE: h, HOME: h, APPDATA: join(h, 'AppData', 'Roaming'), LOCALAPPDATA: join(h, 'AppData', 'Local'), ORCA_BACKGROUND_LAUNCH: '1', ORCA_USER_DATA_PATH: data, ORCA_APP_EXECUTABLE: join(q.root, 'node_modules', 'electron', 'dist', 'electron.exe'), ORCA_APP_EXECUTABLE_NEEDS_APP_ROOT: '1', ...more } }
const cli = () => join(q.root, 'out', 'cli', 'index.js'), noLinks = (s) => s.replace(/\S*(pair|token)\S*=\S+/gi, '(link)').replace(/orca:\/\/\S+/g, '(link)')
async function profile(tag, kind) {
  q.hold(D); let path; if (kind === 'none') { path = `C:\\${tag}\\app`; q.sh('cmd', ['/c', `mkdir ${path} && cd /d ${path} && git init -q && git config core.fsync none && echo a>a.txt && git add . && git -c user.name=qa -c user.email=qa@example.invalid commit -qm base`]) } else { inside(`mkdir -p ~/${tag}/app && cd ~/${tag}/app && git init -q && echo a > a.txt && git add . && git -c user.name=qa -c user.email=qa@example.invalid commit -qm base`); path = `\\\\wsl.localhost\\${D}\\home\\u\\${tag}\\app` }
  await step('start app', () => q.startApp(tag, OFF)); await step('settings', q.basics); const r = await js(`const r=await g().addRepoPath(A.path,'git');await zz(4000);return r?{id:r.id,path:r.path}:null`, { path }); log(`project ${J(r)}`); if (!r) throw new Error('SETUP: the project was not added'); await sleep(3000); await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); verdict(`${kind}: the app alone, core in its main process, leaves no mark`, marks(tag).length === 0, marks(tag))
  if (kind === 'moved') log('marked ' + J(editDomain(tag, 'repos', (v) => { const rows = Array.isArray(v) ? v : Object.values(v), x = rows.find((y) => y.id === r.id); if (!x) throw new Error('SETUP: no saved project row'); x.orcadRetained = { migrationId: 'qa-move', environmentId: 'wsl:qarun' }; return Object.keys(x) })))
}
async function serve(t, tag, kind, electron) {
  q.wsl('--terminate', D); log(`${t}: ${await q.stopDistro(D)}`); if (up()) throw new Error('SETUP: the distro does not stay stopped')
  const early = marks(tag); log(`${t}: mark files before this start ${J(early)}`); for (const f of early) rmSync(f); const e = env(tag, electron ? { ORCA_SERVE_RUNTIME: 'electron' } : {}), port = String(21000 + Math.floor(Math.random() * 9000)), p = spawn(process.execPath, [cli(), 'serve', '--port', port, '--bind', '127.0.0.1', '--no-pairing'], { env: e, cwd: q.root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); let o = '', err = '', ran = null; p.stdout.on('data', (b) => { o += b }); p.stderr.on('data', (b) => { err += b }); const t0 = Date.now()
  for (; Date.now() - t0 < 240000 && !/Orca server ready/.test(o) && p.exitCode === null; await sleep(500)) if (ran === null && up()) ran = Date.now() - t0
  const took = Date.now() - t0; await sleep(1500); const st = spawnSync(process.execPath, [cli(), 'status'], { env: e, cwd: q.root, encoding: 'utf8', timeout: 60000, windowsHide: true }), status = `${st.stdout}${st.stderr}`, js2 = spawnSync(process.execPath, [cli(), 'status', '--json'], { env: e, cwd: q.root, encoding: 'utf8', timeout: 60000, windowsHide: true }).stdout
  for (const t1 = Date.now(); Date.now() - t1 < 40000; await sleep(500)) if (ran === null && up()) ran = Date.now() - t0
  const ready = /Orca server ready/.test(o), node = /Build: /.test(o), mark = existsSync(join(e.ORCA_USER_DATA_PATH, 'served-by-orca-serve')), code = js2?.match(/"wsl_projects_need_app"[\s\S]{0,700}/)?.[0]; log(`${t}: ready ${ready} after ${took} ms, ${node ? 'default server (it prints its build)' : 'no build line: Electron server'}, exit ${p.exitCode}, distro ${ran === null ? 'never started' : 'STARTED after ' + ran + ' ms'}, mark file ${mark}\n--- serve\n${noLinks(o).slice(0, 2500)}\n--- serve, second stream\n${noLinks(err).slice(0, 2500)}\n--- status\n${noLinks(status).slice(0, 2500)}\n--- status --json, this limit\n${code ?? 'none'}`)
  spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { windowsHide: true }); await sleep(3000); const says = (s) => (MOVED.test(s) ? 'moved' : IN.test(s) ? 'in distro' : 'nothing'), want = { distro: 'in distro', moved: 'moved', none: 'nothing' }[kind], info = { server: node ? 'default' : 'electron', atStart: says(o), noteLine: o.match(/^Note:.*$/m)?.[0] ?? null, inStatus: says(status), distroStartedAfter: ran, mark }
  if (!ready || node === electron) return verdict(t, null, { ready, ...info, exit: p.exitCode, err: noLinks(err).slice(-300) }); verdict(`${t}: note at start and in status is "${want}"`, info.atStart === want && info.inStatus === want, info); verdict(`${t}: the file ${MARK} is in the user data folder`, mark, marks(tag)); verdict(`${t}: the distro stays stopped`, ran === null, { distroStartedAfter: ran }) }
/** every place of the profile that holds the mark */
const MARK = 'served-by-orca-serve'
function marks(tag) { const o = [], walk = (d) => { let l; try { l = readdirSync(d, { withFileTypes: true }) } catch { return } for (const x of l) { const f = join(d, x.name); if (x.isDirectory()) walk(f); else if (x.name === MARK) o.push(f) } }; for (const d of new Set([q.dataDir(tag), join(q.dataDir(tag), '..', '..'), join(q.tmp ?? process.env.RUNNER_TEMP, 'ud-' + tag)])) walk(d); return [...new Set(o)] }
/** case 5: the app alone, its core in the backend process, `orca serve` never used */
async function backendOnly(control) {
  app(); const tag = 'snb' + Date.now().toString(36).slice(-4), t = 'app with ORCA_DESKTOP_CORE_OWNER=backend, orca serve never used', path = `C:\\${tag}\\app`
  q.sh('cmd', ['/c', `mkdir ${path} && cd /d ${path} && git init -q && git config core.fsync none && echo a>a.txt && git add . && git -c user.name=qa -c user.email=qa@example.invalid commit -qm base`])
  for (const n of [1, 2]) {
    const up1 = await step('start app ' + n, () => q.startApp(tag, { ...OFF, ORCA_DESKTOP_CORE_OWNER: 'backend' })); if (n === 1) { await step('settings', q.basics).catch((e) => log('settings ' + e.message)); log('project ' + J(await js(`const r=await g().addRepoPath(A.path,'git');await zz(3000);return r?{id:r.id,path:r.path}:null`, { path }).catch((e) => 'ERR ' + e.message))) }
    await sleep(45000); const procs = await q.mainJs(`return require('electron').app.getAppMetrics().filter(x=>x.type==='Utility').map(x=>x.name||x.serviceName)`).catch((e) => 'ERR ' + e.message), repos = await js('return g().repos.length').catch((e) => 'ERR ' + e.message), m = marks(tag), own = /backend/i.test(J(procs)) && repos >= 1; log(`${t}, start ${n}: ${up1}, helper processes ${J(procs)}, projects ${J(repos)}, mark files ${J(m)}`); await q.shot('backend-' + n)
    verdict(control ? `${t}, start ${n}, older build: the mark appears (the test can see it)` : `${t}, start ${n}: no mark file`, own ? (control ? m.length > 0 : m.length === 0) : null, { procs, repos, marks: m }); await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); const after = marks(tag); if (after.length !== m.length) verdict(`${t}, after quit ${n}: no mark file`, control ? null : after.length === 0, after)
  }
}
const tpl = (n) => join(q.root, 'out', n)
function build() {
  const pnpm = (c) => q.sh('cmd.exe', ['/d', '/c', `cd /d ${q.root} && ${c}`], 1500000).slice(-700)
  if (!existsSync(cli())) log('build cli: ' + pnpm('pnpm build:cli')); if (!existsSync(cli())) throw new Error('SETUP: no built command')
  renameSync(tpl('orcad-template'), tpl('tpl-linux')); log('server for Windows: ' + pnpm('node config/scripts/build/mobile-web-app/write-placeholder-mobile-web-bundle.mjs && pnpm build:orcad-prebuilds && node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON config/scripts/orcad-distribution/template/build-orcad-template.mjs --targets win32-x64'))
  if (existsSync(tpl('orcad-template'))) renameSync(tpl('orcad-template'), tpl('tpl-win')); renameSync(tpl('tpl-linux'), tpl('orcad-template')); log('server for Windows built ' + existsSync(tpl('tpl-win')))
}
function windowsServer(on) { if (!existsSync(tpl(on ? 'tpl-win' : 'tpl-linux'))) return; renameSync(tpl('orcad-template'), tpl(on ? 'tpl-linux' : 'tpl-win')); renameSync(tpl(on ? 'tpl-win' : 'tpl-linux'), tpl('orcad-template')) }
async function all() { app(); build(); for (const kind of ['distro', 'moved', 'none']) { const tag = 'sn' + kind[0] + Date.now().toString(36).slice(-4); log(`\n##### ${kind}`); try { await profile(tag, kind) } catch (e) { verdict(`${kind}, profile`, null, 'THREW ' + (e.stack || e)); await q.killApp().catch(() => ''); continue } windowsServer(true); for (const electron of [false, true]) { const t = `${kind}, ${electron ? 'Electron' : 'default'} server`; try { await serve(t, tag, kind, electron) } catch (e) { verdict(t, null, 'THREW ' + (e.stack || e)) } } windowsServer(false) } }
export const run = (control) => cases(['app without orca serve', () => backendOnly(control)], ...(control ? [] : [['orca serve and WSL projects', all]]))
