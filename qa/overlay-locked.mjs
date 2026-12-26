// #83057: remote-server-desktop-overlay.json cannot be read for one whole start of Orca; both the older and the newer unsaved text must survive. Host: Orca's server in the distro
import { spawn } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { hostProject, ready } from './bridge-drop.mjs'
import { edit } from './missing-workspace-texts.mjs'
const { step, log, js, sleep } = q, OFF = { ORCA_WSL_MOVE_AUTO: '0' }, short = (x, n = 2500) => JSON.stringify(x)?.slice(0, n), NAME = 'remote-server-desktop-overlay.json'
const until = async (f, ms, every = 1000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(every)) { const v = await f(); if (v) return v } return null }
const raw = (f) => { try { return readFileSync(f, 'utf8') } catch (e) { return e.code } }
/** the overlay and its copies, and which of the two texts each one holds */
const files = (c) => readdirSync(c.dir).filter((n) => n.startsWith(NAME)).map((n) => { const t = raw(join(c.dir, n)); return [n.slice(NAME.length) || '(the file)', t.length < 12 ? t : t.length, ['OLD', 'NEW', 'MORE'].filter((x) => t.includes(x + c.w))] })
const copies = (c) => files(c).filter(([n]) => /\.(unreadable|unsaved)$/.test(n))
/** no program can read the file while this one runs; with Delete it can still be renamed */
const lock = async (c, share) => { c.lock = held = spawn('pwsh', ['-NoProfile', '-Command', `$f=[IO.File]::Open('${c.file}','Open','Read','${share}');'held';Start-Sleep 3000`], { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] }); let said = ''; c.lock.stdout.on('data', (d) => { said += d }); if (!await until(() => /held/.test(said), 30000, 200)) throw new Error('SETUP: the lock did not start'); const r = raw(c.file); log(`locked (${share}), reading it says ${r.slice(0, 20)}`); if (!/^E[A-Z]+$/.test(r)) throw new Error('SETUP: the file is still readable') }
const unlock = async (c) => { c.lock?.kill(); await sleep(1500); log(`lock released, files ${short(files(c))}`) }
const kill = async () => { log('ended by force ' + String(await q.killApp().catch(String)).slice(0, 60)); await sleep(2500) }
const texts = (c) => js(`const W=A.w,m=v=>['OLD','NEW','MORE'].filter(x=>typeof v==='string'&&v.includes(x+W));return {open:Object.entries(g().editorDrafts||{}).filter(([,v])=>m(v).length).map(([k,v])=>[((g().openFiles||[]).find(f=>f.id===k)?.filePath??k).split('/').pop(),m(v)]),waiting:Object.values(g().strandedEditorDrafts||{}).flat().map(d=>m(d.dirtyDraftContent)).filter(x=>x.length),strip:[...document.querySelectorAll('[data-tab-id]')].filter(e=>e.getClientRects().length).map(e=>e.innerText.trim().slice(0,40)),editor:[...document.querySelectorAll('.monaco-editor .view-lines')].filter(e=>e.offsetParent).map(e=>e.innerText.replace(/\\u00a0/g,' ').slice(0,200)),notices:[...document.querySelectorAll('[data-sonner-toast]')].map(e=>e.innerText.replace(/\\n+/g,' | ').slice(0,200))}`, { w: c.w })
/** what a user finds: every file tab clicked and read */
async function look(c, t) {
  const o = await openIt(c.path); await sleep(6000); const s = await texts(c), shown = []
  for (const name of s.strip.filter((x) => /\.txt/.test(x))) { const k = await q.click(q.rect(`[...document.querySelectorAll('[data-tab-id]')].find(e=>e.getClientRects().length&&e.innerText.trim().slice(0,40)===${JSON.stringify(name)})`)); await sleep(3500); const e = (await texts(c)).editor.join(' '); shown.push([name, /clicked/.test(String(k)), ['OLD', 'NEW', 'MORE'].filter((x) => e.includes(x + c.w))]); await q.shot(`${c.tag}-${t}-${shown.length}`.replace(/\W+/g, '-')) }
  if (!shown.length) await q.shot(`${c.tag}-${t}-none`.replace(/\W+/g, '-')); const n = (x) => shown.filter((r) => r[2].includes(x)).length
  log(`RESULT ${c.name}, ${t}: on screen the older text in ${n('OLD')} tab(s), the newer in ${n('NEW')}, typed later in ${n('MORE')}; tabs ${short(shown)}; files ${short(files(c))} | ${short({ project: o?.path ?? o, ...s })}`); return shown
}
const type = async (c, word) => { const o = await openIt(c.path); if (!o?.id) throw new Error('SETUP: the project does not open: ' + short(o)); for (let i = 0; i < 4; i++) { await step('type ' + word, () => edit(`${c.path}/a.txt`, o.id, 'a.txt', word + c.w)); if ((await texts(c)).open.some(([, m]) => m.includes(word))) return; await sleep(2000) } await q.shot(`${c.tag}-not-typed-${word}`); throw new Error(`SETUP: ${word} is not in the editor`) }
/** the older text is only in the saved file, the file is locked, Orca runs, the newer text is typed */
async function setup(name, share) {
  const w = `v${name.slice(0, 2)}${Date.now().toString(36).slice(-4)}`, tag = 'ov' + w, c = { name, w, tag, path: `/home/u/${w}/cw` }; await hostProject(tag, w); await type(c, 'OLD')
  c.file = await until(() => q.stateFiles(tag).find((f) => f.endsWith(NAME) && raw(f).includes('OLD' + w)), 60000); if (!c.file) throw new Error('SETUP: the older text never reached ' + NAME); c.dir = dirname(c.file); await kill(); log('before the lock ' + short(files(c)))
  await lock(c, share); await step('start with the file locked', () => q.startApp(tag, OFF)); log('host ready ' + await ready(90)); await sleep(5000); log(`RESULT ${name}, file locked, nothing typed: ${short(await texts(c))}`); await type(c, 'NEW'); await sleep(6000); log(`RESULT ${name}, file locked, newer text typed: ${short(await texts(c))}; files ${short(files(c))}`); return c
}
const again = async (c) => { for (const i of [1, 2]) { log(`before start ${i} ${short(files(c))}`); await step(`normal start ${i}`, () => q.startApp(c.tag, OFF)); log('host ready ' + await ready(90)); await sleep(20000); await look(c, `normal start ${i}`); await sleep(6000); await kill() } log(`RESULT ${c.name}, at the end: copies left ${short(copies(c))}, files ${short(files(c))}`) }
/** Help > Restart Orca with the file still locked; the Orca that comes next types nothing and is ended by force */
async function restarted(name, share) {
  const c = await setup(name, share); try {
    await js(`window.api.app.restart();return 1`).catch((e) => log('restart: ' + e)); const pid = readFileSync(join(q.tmp, 'app.pid'), 'utf8').trim(), gone = await until(() => !q.sh('tasklist', ['/FI', `PID eq ${pid}`]).includes(pid), 60000); q.dropFocus()
    log(`RESULT ${name}, Restart Orca: ended by itself ${!!gone}; copies ${short(copies(c))}; files ${short(files(c))}`); if (!gone) { await q.shot(`${c.tag}-restart-still-open`); throw new Error('SETUP: Orca did not end after Restart') }
    await sleep(12000); const mine = q.ps(`Get-CimInstance Win32_Process -Filter "Name='electron.exe'" | ? { $_.CommandLine -match 'ud-${c.tag}' } | % { "$($_.ProcessId)"; Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`); log(`the Orca started by the restart: ${mine.replace(/\s+/g, ' ') || 'did not come'}`); await sleep(2500)
    await step('start, file still locked', () => q.startApp(c.tag, OFF)); log('host ready ' + await ready(60)); await sleep(12000); log(`RESULT ${name}, next start, still locked, nothing typed: ${short(await texts(c))}; files ${short(files(c))}`); await kill()
  } finally { await unlock(c) } await again(c)
}
let held = null
const cases = {
  /** the file becomes readable while Orca runs, then Orca is ended by force */
  async released() { const c = await setup('released', 'None'); await unlock(c); await type(c, 'MORE'); await sleep(9000); log(`RESULT released, readable again while Orca runs: ${short(await texts(c))}; files ${short(files(c))}`); await kill(); await again(c) },
  held: () => restarted('held', 'None'),
  renamed: () => restarted('renamed', 'Delete')
}
export async function run(...names) { app(); for (const n of names) { log(`##### ${n}`); try { await cases[n]() } catch (e) { log(`CASE ${n} THREW ` + e.stack); await q.shot('threw-' + n).catch(() => '') } held?.kill(); await q.killApp().catch(() => '') } process.exit(0) }
