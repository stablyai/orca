// #87284: the bridge goes off through the share in the code (50 of 100), in a packaged build with a released version number. No QA switch in any counted start. The install numbers were worked out beforehand with the product's own function
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:https'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import * as q from './lib.mjs'
import './packaged.mjs'
import { noUsage } from './no-usage.mjs'
import { openIt } from './drafts.mjs'
import { presence } from './released.mjs'
import { add, begin, dlg, openDialog, press, settled, start as pressMove, U, verdict } from './mv.mjs'
import { works } from './move-hold.mjs'
import { shown } from './no-node.mjs'
const { log, js, sleep, step } = q, D = 'qarun', J = (x, n = 1500) => (typeof x === 'string' ? x : JSON.stringify(x) ?? 'undefined').slice(0, n), MIN = 60000
const ID = { 3: '5a5a5a5a-0000-4000-8000-000000000079', 49: '5a5a5a5a-0000-4000-8000-000000000027', 50: '5a5a5a5a-0000-4000-8000-00000000006f' }
const MOVES = 'wsl-move-orchestrator.json', HOLDS = 'wsl-host-setup-failures.json', CACHE = 'wsl-hosts-policy-stable.json', URLPATH = '/stablyai/orca/releases/download/wsl-hosts-policy-stable/wsl-hosts-policy.json'
const file = (tag, n) => join(q.dataDir(tag), n), text = (tag, n) => existsSync(file(tag, n)) ? readFileSync(file(tag, n), 'utf8') : null
globalThis.PAGE_UP = async () => log('user there ' + J(await presence(true).catch(String)))
/** the install number, written while Orca is closed */
function setId(tag, id) {
  let done = 0; const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const f = join(d, e.name); if (e.isDirectory()) { if (!/cache|gpu|blob|indexeddb|^logs$/i.test(e.name)) walk(f) } else if (e.name === 'profile-state.db') {
    const db = new DatabaseSync(f), row = db.prepare("select payload from profile_state_documents where domain='settings'").get(); if (!row) { log(`no settings in ${f}`); db.close(); continue } const v = JSON.parse(row.payload); log(`install number before: ${v.telemetry?.installId ? 'one of its own' : 'none'}`); v.telemetry = { ...v.telemetry, installId: id }
    const t = JSON.stringify(v), rev = Number(db.prepare("select value from profile_state_meta where key='revision'").get().value) + 1; db.exec('begin'); db.prepare("update profile_state_meta set value=? where key='revision'").run(String(rev)); db.prepare("update profile_state_documents set payload=?,revision=?,content_hash=?,updated_at=? where domain='settings'").run(t, rev, createHash('sha256').update(t, 'utf8').digest('hex'), Date.now()); db.exec('commit; pragma wal_checkpoint(truncate)'); db.close(); done++ } } }
  walk(q.dataDir(tag)); log(`install number ${id} written to ${done} profiles`); if (!done) throw new Error('SETUP: the install number was not written') }
const quit = async (t, tag) => { await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); await sleep(3000); for (const n of [MOVES, HOLDS, CACHE]) log(`FILE after ${t}: ${n} ${text(tag, n) ?? '(none)'}`) }
/** one project in the distro, added with the bridge on; this start is not counted */
async function ready(tag, w, n) { await begin(tag, w, ['aa']); await globalThis.PK.welcome(); await js(`await g().updateSettings({experimentalWslHosts:true});await zz(1500);return 1`); await add(U(w, 'aa')); log(q.wsl('-d', D, '-u', 'u', '--', 'bash', '-c', `echo new > ~/${w}/aa/b.txt; echo written`)); const l = await js(`return g().repos.map(r=>[r.path,r.executionHostId||'local'])`); log('projects ' + J(l)); if (!l.some(([p]) => p === U(w, 'aa'))) throw new Error('SETUP: no project'); await quit('the set-up', tag); setId(tag, ID[n]) }
/** a counted start: of Orca's variables only the background start is set; the app adds some of its own */
async function launch(t, tag, n, want, reason = null) {
  q.hold(D); await step(`START ${t}`, () => q.startApp(tag)); const flags = [], t0 = Date.now(); while (Date.now() - t0 < 40000) { const v = await js(`return g().wslBridgeOffline??null`).catch(() => 'reload'); if (flags.at(-1)?.[1] !== v) flags.push([Math.round((Date.now() - t0) / 1000), v]); await sleep(700) }
  const [packaged, version, vars, dnt] = await q.mainJs(`const {app}=require('electron');return [app.isPackaged,app.getVersion(),Object.keys(process.env).filter(k=>/^ORCA_/.test(k)),process.env.DO_NOT_TRACK]`), id = await js(`return g().settings.telemetry?.installId??''`), x = await shown(), b = createHash('sha256').update(`wsl-move-auto-move:${id}`).digest().readUInt32BE(0) % 100
  log(`FACTS ${t}: packaged ${packaged}, version ${version}, ORCA variables ${J(vars)}, DO_NOT_TRACK ${dnt}, install number ${id} = share number ${b}, policy at the download address ${J(await globalThis.PK.policy(), 200)}, saved policy ${text(tag, CACHE) ?? '(none)'}`); log(`WINDOW ${t}: ${J(x, 2500)}`); await q.shot(t.replace(/\W+/g, '-'))
  if (!packaged || version !== '1.4.329' || vars.some((v) => /QA|MOVE_AUTO|BRIDGE/.test(v)) || b !== n) { verdict(`${t}: start state`, null, { packaged, version, vars, b }); throw new Error('SETUP: other start state') }
  verdict(`${t}: ${want}`, want === 'offline' ? x.flag === true && flags.every(([, v]) => v !== false) : x.flag !== true && !x.strip?.length && !x.offline && flags.every(([, v]) => v !== true), { share: b, flags, marks: x.offline, strip: x.strip?.length }); if (reason) verdict(`${t}: the saved reason is ${reason}`, (text(tag, HOLDS) ?? '').includes(`"${reason}"`), text(tag, HOLDS)); return x }
const STRIP = `[...document.querySelectorAll('[data-wsl-bridge-offline-strip]')].find(e=>e.getClientRects().length)`
/** what the user can do: Move and Remove on the project, and no terminal through the bridge */
async function ways(t, w) { await openIt(U(w, 'aa')); await sleep(5000); const s = await js(`return {text:(${STRIP})?.innerText.replace(/\\n+/g,' | ')??null,buttons:[...((${STRIP})?.querySelectorAll('button')??[])].map(b=>b.innerText.trim()+(b.disabled?' [disabled]':'')),marks:[...document.querySelectorAll('[data-repo-wsl-bridge-offline]')].filter(e=>e.getClientRects().length).length,terminals:[...document.querySelectorAll('.xterm')].filter(e=>e.offsetParent).length}`); await q.shot(`${t}-strip`.replace(/\W+/g, '-')); verdict(`${t}: Move and Remove are offered, the project is marked, no terminal`, s.buttons.some((b) => /^Move/.test(b) && !/disabled/.test(b)) && s.buttons.some((b) => /^Remove/.test(b) && !/disabled/.test(b)) && s.marks > 0 && !s.terminals, s) }
const rows = () => js(`return g().repos.map(r=>[r.path,r.executionHostId||'local'])`).catch(() => [])
/** stands in for the download address, for this app alone: a certificate that only this runner trusts, and a name rule in the app's own start */
let served = null; const asked = []
async function standIn() {
  const d = join(q.tmp, 'stand-in-policy'); mkdirSync(d, { recursive: true }); const o = 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe', c = join(d, 'c.pem'), k = join(d, 'k.pem'); log('certificate ' + q.sh(o, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', k, '-out', c, '-days', '2', '-subj', '/CN=github.com', '-addext', 'subjectAltName=DNS:github.com', '-config', 'C:\\Program Files\\Git\\usr\\ssl\\openssl.cnf']).slice(-200)); if (!existsSync(c)) throw new Error('SETUP: no certificate'); log(q.ps(`(Import-Certificate -FilePath '${c}' -CertStoreLocation Cert:\\LocalMachine\\Root).Subject`))
  const s = createServer({ key: readFileSync(k), cert: readFileSync(c) }, (req, res) => { const hit = req.url === URLPATH && served; if (req.url === URLPATH) asked.push([new Date().toISOString().slice(11, 19), served ? JSON.parse(served).revision : 404]); res.writeHead(hit ? 200 : 404, { 'content-type': 'application/json' }); res.end(hit ? served : 'none') }); await new Promise((r) => s.listen(0, '127.0.0.1', r)); globalThis.EXTRA_ARGS = [`--host-resolver-rules=MAP github.com 127.0.0.1:${s.address().port}`]; log('stand-in for the download at port ' + s.address().port) }
const serve = (name, revision) => { const { version, ...rest } = JSON.parse(readFileSync(join(process.env.GITHUB_WORKSPACE, 'config', 'wsl-hosts-policy', `${name}.json`), 'utf8')); served = JSON.stringify({ version, revision, ...rest }); log(`SERVED from now on: ${name} ${served}`) }
async function saved(t, tag, revision) { for (let i = 0; i < 40 && !(text(tag, CACHE) ?? '').includes(String(revision)); i++) await sleep(1500); verdict(`${t}: the app downloaded and saved it`, (text(tag, CACHE) ?? '').includes(String(revision)), { saved: text(tag, CACHE), asked: asked.slice(-3) }) }
const cases = {
  async inside(tag, w) {
    await ready(tag, w, 49); for (const t of ['1 inside, first start', '1 inside, restart']) { await launch(t, tag, 49, 'offline'); await ways(t, w); if (/first/.test(t)) await quit(t, tag) }
    await openDialog(); log('REPORT dialog ' + J(await settled(150000), 2500)); await q.shot('1-dialog'); log('MOVE ' + J(await pressMove(), 1800)); await sleep(6000); await q.leaveSettings().catch(() => ''); let l = []; const on = () => l.some(([p, h]) => p === `/home/u/${w}/aa` && h !== 'local') && !l.some(([p]) => p === U(w, 'aa')); for (let i = 0; i < 100 && !on(); i++) { await sleep(3000); l = await rows() } verdict('1 inside: Move takes the project to the WSL host', on(), l); await quit('the move', tag); await launch('1 inside, after the move', tag, 49, 'offline'); l = await rows(); verdict('1 inside, after the move: on the host once', on(), l) },
  async outside(tag, w) { await ready(tag, w, 50); for (const t of ['2 outside, first start', '2 outside, restart']) { await launch(t, tag, 50, 'online'); await works(t, w, 'aa'); await quit(t, tag) } },
  async hold(tag, w) {
    await ready(tag, w, 3); const v = J({ version: 1, distros: { [`local-wsl:${D}`]: { distro: D, state: { kind: 'backoff', nextAttemptAt: Date.now() + 360 * MIN, reason: 'wsl_move_pause_failed', retries: 4 }, attempts: 0, appVersion: '1.4.329', updatedAt: Date.now(), answer: null, failing: { tries: 4, since: Date.now() - 25 * 60 * MIN, last: Date.now() } } } }, 5000); writeFileSync(file(tag, MOVES), v); rmSync(file(tag, HOLDS), { force: true }); log(`SEEDED ${v}`)
    for (const t of ['3 inside with failing moves, first start', '3 inside with the saved hold, restart']) { await launch(t, tag, 3, 'online', 'keeps_failing'); await works(t, w, 'aa'); await quit(t, tag) }
    for (const n of [MOVES, HOLDS]) rmSync(file(tag, n), { force: true }); log('CONTROL: the hold and the failed moves are taken out'); await launch('3 control without the hold', tag, 3, 'offline'); await quit('the control', tag) },
  async policy(tag, w) {
    await standIn(); await ready(tag, w, 3); await launch('4 nothing published', tag, 3, 'offline'); await quit('nothing published', tag); serve('bridge-online', 2026123001)
    await launch('4 bridge-online arrives in this run', tag, 3, 'offline'); await saved('4 bridge-online', tag, 2026123001); log(`REPORT in the run that downloaded it: ${J((await shown()).flag)}`); await quit('bridge-online arrived', tag)
    await launch('4 next start', tag, 3, 'online'); await works('4 next start', w, 'aa'); await quit('the start with bridge-online', tag); serve('undo', 2026123002)
    await launch('4 undo arrives in this run', tag, 3, 'online'); await saved('4 undo', tag, 2026123002); await works('4 undo arrived', w, 'aa'); await quit('undo arrived', tag)
    for (const t of ['4 after undo', '4 after undo, restart']) { await launch(t, tag, 3, 'offline'); await ways(t, w); await quit(t, tag) } log('asked for the policy: ' + J(asked)) },
}
export async function run(name) {
  noUsage(); q.hold(D); const exe = join(process.env.GITHUB_WORKSPACE, 'dist', 'win-unpacked', 'Orca.exe'); if (!existsSync(exe)) { log('SETUP: no packaged app'); process.exit(0) } globalThis.PACKED_EXE = exe; const id = Date.now().toString(36).slice(-4); log(`##### ${name}, packaged app of ${spawnSync('git', ['-C', process.env.GITHUB_WORKSPACE, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim()}`)
  try { await cases[name]('s' + id, 's' + id) } catch (e) { log(`CASE ${name} THREW ${e.stack}`); verdict(`case ${name} ran to its end`, null, e.message); await q.shot(`threw-${name}`).catch(() => '') } finally { await q.killApp().catch(() => '') } process.exit(0) }
