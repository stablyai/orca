// the published Windows installers of v1.4.323 and v1.4.324 on a runner without a checkout of Orca. Synthetic data, no telemetry
import { copyFileSync, existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import * as q from './lib.mjs'
const { log, sleep, js } = q, J = (x, n = 3000) => (typeof x === 'string' ? x : JSON.stringify(x) ?? 'undefined').slice(0, n)
process.env.DO_NOT_TRACK = '1'
// every round gets a profile and a project of its own
globalThis.MVU = 'pk' + Date.now().toString(36).slice(-4)
const file = (v) => join(q.tmp, `orca-${v}.exe`), RULE = 'qa-orca-no-internet'; let exe = null, now = null, have = null, FROM = '1.4.323', TO = '1.4.324'
const get = (v) => { const u = `https://github.com/stablyai/orca/releases/download/v${v}/orca-windows-setup.exe`, t = Date.now(); log(`${u}: ` + q.sh('curl.exe', ['-fsSL', '--retry', '3', '-o', file(v), u], 600000) + ` ${statSync(file(v)).size} bytes in ${Date.now() - t} ms; ` + q.ps(`$s=Get-AuthenticodeSignature '${file(v)}'; "$($s.Status) $($s.SignerCertificate.Subject)"; (Get-FileHash '${file(v)}').Hash`).replace(/\s+/g, ' ')) }
const version = () => q.ps(`(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' -ErrorAction SilentlyContinue | ? DisplayName -match '^Orca').DisplayVersion`).trim() + ', exe ' + q.ps(`(Get-Item '${exe}').LastWriteTimeUtc.ToString('s')`).trim()
const list = (d, min, o = []) => { let l = []; try { l = readdirSync(d, { withFileTypes: true }) } catch {} for (const e of l) { const f = join(d, e.name); if (e.isDirectory()) list(f, min, o); else try { const s = statSync(f); if (s.size >= min) o.push([f.replace(q.tmp, ''), s.size, new Date(s.mtimeMs).toISOString().slice(11, 19)]) } catch {} } return o }
/** the unpacked app that this job packaged from main; it never came through an installer */
function unpacked() { exe = join(process.env.GITHUB_WORKSPACE, 'dist', 'win-unpacked', 'Orca.exe'); if (!existsSync(exe)) throw new Error('SETUP: no packaged app'); globalThis.PACKED_EXE = exe; have = 'main'; const tpl = list(join(exe, '..', 'resources', 'orcad-template'), 0); log(`packaged main ${q.sh('git', ['-C', process.env.GITHUB_WORKSPACE, 'rev-parse', 'HEAD'])}: ${exe}; server files in it: ${tpl.length} files, ${tpl.reduce((a, [, n]) => a + n, 0)} bytes`) }
function install(v, update) {
  if (v === 'main') return unpacked()
  const t = Date.now(), r = spawnSync(file(v), [...(update ? ['--updated'] : []), '/S'], { timeout: 600000, windowsHide: true }); exe = q.ps(`Get-ChildItem "$env:LOCALAPPDATA\\Programs","$env:ProgramFiles" -Recurse -Depth 2 -Filter Orca.exe -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName`).trim()
  if (!exe || !existsSync(exe)) throw new Error(`SETUP: v${v} is not installed, exit ${r.status}`); globalThis.PACKED_EXE = exe; now = version(); have = v; const res = join(exe, '..', 'resources'), tpl = join(res, 'orcad-template'), parts = list(tpl, 0)
  log(`installed v${v}${update ? ' over the old one' : ''} in ${Date.now() - t} ms, exit ${r.status}: ${exe} ${now}; server files that came with the installer: ${parts.length} files, ${parts.reduce((a, [, s]) => a + s, 0)} bytes`) }
/** stands in for `use`: v1.4.323 first, then the update over it, as the updater does it */
globalThis.PACKED = (old) => { const want = old ? FROM : TO; if (!have) install(want, false); else if (have !== want) { log('Orca processes at the update: ' + q.ps(`(Get-Process Orca -ErrorAction SilentlyContinue).Count`)); log(`version on disk before the update: ${version()}`); install(want, true) } log(`== published build ${version()}`) }
/** the app's own windows and helpers only; the distro and this script keep their network */
const block = (on) => log(`block ${on}: ` + q.ps(on ? `Get-NetFirewallProfile | % { "$($_.Name) $($_.Enabled)" }; Set-NetFirewallProfile -All -Enabled True; Get-ChildItem '${join(exe, '..')}' -Recurse -Filter *.exe | % { New-NetFirewallRule -DisplayName '${RULE}' -Direction Outbound -Action Block -Program $_.FullName -RemoteAddress Internet | Out-Null }; "rules $((Get-NetFirewallRule -DisplayName '${RULE}').Count)"` : `Remove-NetFirewallRule -DisplayName '${RULE}'; 'removed'`, 300000).replace(/\s+/g, ' '))
const reach = () => q.mainJs(`const {net}=require('electron');const o=[];for(const u of ['https://github.com/robots.txt','https://raw.githubusercontent.com/stablyai/orca/main/package.json']){const t=Date.now();try{const r=await net.fetch(u,{signal:AbortSignal.timeout(15000),cache:'no-store'});o.push([u,r.status,Date.now()-t])}catch(e){o.push([u,String(e.message),Date.now()-t])}}return o`).catch(String)
const seenNow = async (t) => { log(`WINDOW ${t}: ` + J(await js(`return {toasts:[...document.querySelectorAll('[data-sonner-toast],[role=dialog],[role=alert]')].filter(e=>e.getClientRects().length).map(e=>e.innerText.replace(/\\s*\\n+\\s*/g,' | ').slice(0,400)),text:document.body.innerText.replace(/\\s*\\n+\\s*/g,' | ').slice(0,1800)}`).catch(String))); await q.shot(t.replace(/\W+/g, '-')).catch(() => '') }
/** what the app asked the internet for through Chromium, newest start last, and every big file it wrote */
function traffic() {
  for (const f of readdirSync(q.tmp).filter((f) => /^net-\d+\.json$/.test(f)).sort()) { const lines = readFileSync(join(q.tmp, f), 'utf8').split('\n'), types = lines[0].match(/"logEventTypes":(\{[^}]*\})/)?.[1], T = Object.fromEntries(Object.entries(JSON.parse(types ?? '{}')).map(([k, v]) => [v, k])), src = {}
    for (const l of lines) { let e; try { e = JSON.parse(l.replace(/,\s*$/, '')) } catch { continue } const id = e.source?.id; if (id === undefined) continue; const s = (src[id] ??= { url: null, bytes: 0, from: null, to: null, err: null }); if (e.params?.url && /URL_REQUEST/.test(T[e.type] ?? '')) s.url ??= e.params.url; if (/URL_REQUEST_JOB_FILTERED_BYTES_READ/.test(T[e.type] ?? '')) s.bytes += e.params?.byte_count ?? 0; if (e.params?.net_error) s.err = e.params.net_error; s.from ??= Number(e.time); s.to = Number(e.time) }
    const o = Object.values(src).filter((s) => /^https?:/.test(s.url ?? '') && !/127\.0\.0\.1|localhost/.test(s.url)).map((s) => `${s.url.split('?')[0].slice(0, 150)} ${s.bytes} bytes ${s.to - s.from} ms${s.err ? ' error ' + s.err : ''}`); log(`TRAFFIC ${f} (${lines.length} lines, ${Object.keys(T).length} types)\n  ` + (o.join('\n  ') || 'nothing')) }
  log('FILES of 2 MB and more in the profile and home\n  ' + readdirSync(q.tmp).filter((d) => /^(ud|home)-/.test(d)).flatMap((d) => list(join(q.tmp, d), 2e6)).map((x) => x.join(' ')).join('\n  ')) }
/** the app's own restart, which a drive project's move uses; a project move to a WSL host only reloads the window */
async function comesBack(t) {
  // the old debugging port stays with left-over children, so the process list decides, not the port
  const mains = () => q.ps(`Get-CimInstance Win32_Process -Filter "Name='Orca.exe'" | ? { $_.CommandLine -notmatch '--type=' -and $_.CommandLine -match 'ud-back' } | % { "$($_.ProcessId) $($_.CreationDate.ToUniversalTime().ToString('HH:mm:ss')) kids $((Get-CimInstance Win32_Process -Filter ('ParentProcessId=' + $_.ProcessId)).Count)" }`).split(/\r?\n/).filter(Boolean)
  try { log(`${t}: ` + await q.startApp('back')); await sleep(5000); const a = mains(), t0 = Date.now(); log('where: ' + J(await q.mainJs(`const {app}=require('electron');return [app.isPackaged,app.getVersion(),app.getPath('userData'),app.getAppPath()]`).catch(String))); log('before the restart ' + J(a)); js(`window.api.app.relaunch();return 1`).catch(() => '')
    let last = '', fresh = null, ms = null; const old = a[0]?.split(' ')[0]; while (Date.now() - t0 < 60000) { const b = mains(); if (J(b) !== last) { last = J(b); log(`+${Math.round((Date.now() - t0) / 1000)} s main processes ${last}`) } const f = b.find((x) => x.split(' ')[0] !== old); if (f && !fresh) { fresh = f; ms = Date.now() - t0 } await sleep(1500) }
    const end = mains(), same = fresh && end.some((x) => x.split(' ')[0] === fresh.split(' ')[0]); log(`VERDICT ${fresh && !end.some((x) => x.split(' ')[0] === old) && end.some((x) => Number(x.match(/kids (\d+)/)?.[1]) > 1) ? 'PASS' : 'FAIL'} ${t}: comes back by itself after its own restart | old ${J(a)}, new ${fresh} seen after ${ms} ms, 60 s later ${J(end)}`) } catch (e) { log(`COMES BACK THREW ${t} ${e.stack}`) }
  q.ps(`Stop-Process -Name Orca -Force -ErrorAction SilentlyContinue`); await sleep(4000) }
/** a new profile starts with the welcome steps over the whole window: "Set up later", as a user can */
async function welcome() { const o = []; for (let i = 0; i < 6; i++) { const c = await q.click(q.rect(`[...document.querySelectorAll('button')].find(b=>b.getClientRects().length&&/^(Set up later|Skip|Not now|Got it)$/.test(b.innerText.trim()))`)).catch(String); if (/NOT FOUND/.test(c)) break; o.push(c); await sleep(1500) } log('welcome steps closed: ' + J(o)); await q.shot('after-welcome').catch(() => '') }
globalThis.PK = { to: () => TO,  welcome, block, reach, seenNow, traffic, comesBack }
const policy = () => q.mainJs(`const {net}=require('electron');const r=await net.fetch('https://github.com/stablyai/orca/releases/download/wsl-hosts-policy-stable/wsl-hosts-policy.json',{cache:'no-store'});return [r.status,(await r.text()).slice(0,300)]`).catch(String)
globalThis.PK.policy = policy
/** `from`: the version that is updated; `auto`: that version must move the project by itself */
export async function published(mode, from = '1.4.323', auto = false, to = '1.4.324') { FROM = from; TO = to; try { for (const v of new Set([FROM, TO])) if (v !== 'main') get(v); globalThis.PACKED(true); if (mode === 'published') await comesBack('v' + FROM) } catch (e) { log('SETUP THREW ' + e.stack); process.exit(0) } const { run } = await import('./moved-update.mjs'); await run(mode, auto) }
/** the packaged app in the drive rounds: Repair, and the move out of a distro with the app's own restart */
export async function onDrive(...names) { globalThis.PACKED_TAG = 'ud-rep'; try { unpacked(); await comesBack('vmain') } catch (e) { log('SETUP THREW ' + e.stack); process.exit(0) } const { run } = await import('./drive-repair.mjs'); await run(...names) }
/** one published version, installed fresh; the file must be the release's own */
export function only(v, sha) { TO = v; get(v); const h = q.ps(`(Get-FileHash '${file(v)}').Hash`).trim().toLowerCase(); if (h !== sha) throw new Error('SETUP: other file ' + h); globalThis.PACKED(false) }

/** two published versions, `to` installed over `from`; both files must be the releases' own */
export function pair(from, sha1, to, sha2) { FROM = from; TO = to; for (const [v, sha] of [[from, sha1], [to, sha2]]) { get(v); const h = q.ps(`(Get-FileHash '${file(v)}').Hash`).trim().toLowerCase(); if (h !== sha) throw new Error('SETUP: other file ' + h) } }
/** `from` as published, then the app that this run packaged, on the same profile */
export function thenOwn(from, sha) { FROM = from; TO = 'main'; get(from); const h = q.ps(`(Get-FileHash '${file(from)}').Hash`).trim().toLowerCase(); if (h !== sha) throw new Error('SETUP: other file ' + h) }
export const ownRuns = () => have === 'main'
/** `from` as published and installed; `over()` runs the installer that this run built over it, as the updater does */
export function thenInstaller(from, sha, own, to = '1.4.329') { FROM = from; TO = to; get(from); const h = q.ps(`(Get-FileHash '${file(from)}').Hash`).trim().toLowerCase(); if (h !== sha) throw new Error('SETUP: other file ' + h); if (!existsSync(own)) throw new Error('SETUP: no installer of its own'); copyFileSync(own, file(TO)); install(from, false); return () => { install(TO, true); return now } }
/** one of the files in the temp folder, installed fresh or over the version before, as the updater does it */
export const installAs = (v, update) => { install(v, update); return now }
