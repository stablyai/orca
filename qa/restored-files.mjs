// #83368: two files of a project on the WSL host open, one with unsaved text; Orca ended and started again: does each file show its content, when, and what does the log say meanwhile. No agent involved
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { hostProject, hostButton, ready } from './bridge-drop.mjs'
import { byDialog } from './who-gets-stuck.mjs'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
const { step, log, js, sleep } = q, OFF = { ORCA_WSL_MOVE_AUTO: '0' }, short = (x, n = 900) => JSON.stringify(x)?.slice(0, n), WORD = 'UNSAVED-TEXT '
const V = `[...document.querySelectorAll('.monaco-editor .view-lines')].find(e=>e.offsetParent)`
export const look = () => js(`return {tab:g().activeFileId?decodeURIComponent(g().activeFileId).split('/').pop():null,text:${V}?.innerText?.replace(/\\u00a0/g,' ')??null,loading:[...document.querySelectorAll('div,span')].filter(e=>e.offsetParent&&!e.children.length&&/^Loading/.test(e.innerText)).map(e=>e.innerText)}`).catch((e) => ({ error: String(e) }))
export const appLog = (tag) => { const f = readdirSync(q.out).filter((f) => f.startsWith(`app-${tag}-`)).sort().at(-1); return readFileSync(join(q.out, f), 'utf8') }, pairing = (tag) => (appLog(tag).match(/Runtime environment pairing changed/g) ?? []).length
export const drafts = () => js(`return Object.entries(g().editorDrafts||{}).map(([k,v])=>[decodeURIComponent(k).split('/').pop(),v])`)
const openFile = (p, n) => js(`const w=Object.values(g().worktreesByRepo).flat().find(w=>w.path===A.p);await g().openFile({filePath:A.p+'/'+A.n,relativePath:A.n,worktreeId:w.id,language:'plaintext',mode:'edit'});await zz(5000);return (g().openFiles||[]).map(f=>[f.filePath.split('/').pop(),f.isDirty])`, { p, n })
export const tab = (n) => q.click(q.rect(`[...document.querySelectorAll('[role=tab],[data-tab-id]')].find(e=>e.offsetParent&&e.innerText.trim().split('\\n')[0].startsWith(${JSON.stringify(n)}))`))
const WANT = { 'dirty.txt': WORD.trim(), 'clean.txt': 'content of clean' }
/** ms until the file on screen shows its text, or null */
export async function until(tag, n, ms) { const t = Date.now(), p0 = pairing(tag); let last = null; while (Date.now() - t < ms) { last = await look(); if (last.text?.includes(WANT[n])) return { ms: Date.now() - t, pairingLines: pairing(tag) - p0 }; await sleep(250) } return { ms: null, last, pairingLines: pairing(tag) - p0 } }
export async function run(starts) {
  app(); const id = Date.now().toString(36).slice(-4), tag = 'rf' + id, w = 'rf' + id, p = `/home/u/${w}/cw`, all = []
  try {
    const made = await hostProject(tag, w); log(q.wsl('-d', 'qarun', '-u', 'u', '--', 'bash', '-c', `cd ${p} && echo content of clean > clean.txt && echo content of dirty > dirty.txt && ls`)); await sleep(3000)
    // The host was added by a direct call; one restart first, so that the window has read its host list the ordinary way
    await sleep(8000); await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); q.hold('qarun'); await step('start before the files are opened', () => q.startApp(tag, OFF)); if (!await ready(60)) { log(short(await hostButton())); if (!await ready(90)) throw new Error('SETUP: host not connected'); await q.leaveSettings() } await sleep(10000); await js(`g().setActiveWorktree(A.id);await zz(4000);return 1`, { id: made.id })
    const shown = async (n) => { for (let k = 0; k < 6; k++) { const l = await look(); if (l.text?.includes(n === 'clean.txt' ? 'content of clean' : 'content of dirty')) return true; const c = await q.click(q.rect(`[...document.querySelectorAll('button')].find(b=>b.offsetParent&&/^Retry$/.test(b.innerText.trim()))`)); if (/clicked/.test(c)) { log(`${n}: Orca said ${short(await js(`return (document.body.innerText.match(/Unable to load file[^]*?Retry/)||[''])[0]`))}, Retry pressed`); await q.shot(`open-${n}-${k}`) } await sleep(5000) } return false }
    for (const n of ['clean.txt', 'dirty.txt']) { log(`open ${n} ` + short(await openFile(p, n))); if (!await shown(n)) throw new Error(`SETUP: ${n} does not open before the first restart`) }
    log('open ' + short([await openFile(p, 'clean.txt'), await look(), await openFile(p, 'dirty.txt'), await look()])); const X = (await q.win('main')) ?? (await q.win('*')), at = await X.ev(q.rect(V)); if (!Array.isArray(at)) throw new Error('SETUP: no editor before the first restart'); await X.clickAt(at); await X.press('End', 35, 2); for (const c of WORD) await X.char(c); X.close(); await sleep(8000); log('typed ' + short(await look()) + ' drafts ' + short(await drafts())); if (!JSON.stringify(await drafts()).includes(WORD.trim())) throw new Error('SETUP: the text is not kept as unsaved'); await q.shot('before')
    for (let i = 1; i <= starts; i++) {
      const first = i % 2 ? 'dirty.txt' : 'clean.txt', second = i % 2 ? 'clean.txt' : 'dirty.txt'; log(`${first} on screen before the end: ` + short([await tab(first), await sleep(4000), await look()])); await sleep(4000)
      log('ended by force, the unsaved text is on disk ' + String(await q.killApp()).slice(0, 60)); await sleep(4000); q.hold('qarun'); await step(`start ${i}`, () => q.startApp(tag, OFF)); const before = pairing(tag), l0 = await look()
      const a = await until(tag, l0.tab in WANT ? l0.tab : first, 60000); await q.shot(`start-${i}-first`); const d = await drafts(), kept = d.filter(([k, v]) => k === 'dirty.txt' && v.includes(WORD.trim())).length; let help = null
      if (a.ms === null) { await js(`const o=Object.values(g().worktreesByRepo).flat().find(x=>x.id!==A.id);if(o)g().setActiveWorktree(o.id);await zz(4000);g().setActiveWorktree(A.id);await zz(1000);return 1`, { id: made.id }); help = await until(tag, l0.tab in WANT ? l0.tab : first, 20000); await q.shot(`start-${i}-after-switching`) }
      const c = await tab(second), b = await until(tag, second, 30000); await q.shot(`start-${i}-second`); const r = { start: i, onScreen: l0.tab, first: a, afterSwitching: help, second: [second, c, b], unsavedKept: kept === 1, pairingBefore: before, pairingAll: pairing(tag) }; all.push(r); log(`RESULT start ${i}: ${short(r, 1500)}`)
      if (pairing(tag)) log('LOG LINES ' + appLog(tag).split('\n').filter((l) => /pairing changed|Error occurred/.test(l)).slice(0, 12).join(' / ').slice(0, 1500))
    }
  } catch (e) { log('CASE THREW ' + e.stack); await q.shot('threw').catch(() => '') } finally { log(`RESULT all ${short(all.map((r) => [r.onScreen, r.first.ms, r.second[0], r.second[2].ms, r.unsavedKept, r.pairingAll]), 3000)}`); try { await q.killApp() } catch {} process.exit(0) }
}

/** a new profile, the host added by the dialog or by the direct call, files opened right away: does Orca say it can't tell the file's host? */
export async function owner(...ways) {
  app(); const all = []; let i = 0
  for (const way of ways) {
    const id = `${++i}${Date.now().toString(36).slice(-4)}`, tag = 'ow' + id, w = 'ow' + id, p = `/home/u/${w}/cw`, r = { way }
    try {
      const envs = () => js(`return (g().runtimeEnvironments??[]).map(e=>e.id)`), made = await hostProject(tag, w, way === 'dialog' ? { add: byDialog } : {}); r.hostListInWindow = await envs()
      log(q.wsl('-d', 'qarun', '-u', 'u', '--', 'bash', '-c', `cd ${p} && echo content of one > one.txt && echo content of two > two.txt && echo content of three > three.txt && echo content of four > four.txt && ls`)); await sleep(3000)
      const seen = async (n) => { const t = Date.now(); let l, bad; while (Date.now() - t < 15000) { l = await look(); bad = await js(`return (document.body.innerText.match(/Unable to load file[^]*?Retry/)||[null])[0]`); if (bad || l.text?.includes(`content of ${n}`)) break; await sleep(250) } if (bad || !l.text) await q.shot(`${way}-${i}-${n}`); return bad ? bad.replace(/\n+/g, ' | ') : l.text?.includes(`content of ${n}`) ? 'shown' : `NOT SHOWN ${short(l)}` }
      for (const n of ['one', 'two']) { await openFile(p, `${n}.txt`); r[`${n}, opened by a call`] = await seen(n) }
      for (const n of ['three', 'four']) { let c; for (let k = 0; k < 10; k++) { c = await q.click(q.rect(`[...document.querySelectorAll('span,div')].filter(e=>e.offsetParent&&!e.children.length&&e.textContent.trim()==='${n}.txt'&&!e.closest('[role=tab],[data-tab-id]')).at(-1)`)); if (/clicked/.test(c)) break; await sleep(1500) } await sleep(1500); r[`${n}, clicked in the file list`] = [c, await seen(n)] }
      r.hostListAfter = await envs(); r.files = await js(`return (g().openFiles??[]).map(f=>[f.relativePath,f.runtimeEnvironmentId??null,!!f.operationProvenance])`); r.pairingLines = pairing(tag); if (JSON.stringify(r).includes('verify which host')) log('APP LOG ' + appLog(tag).slice(-3000))
    } catch (e) { r.threw = e.stack.slice(0, 400); await q.shot(`${way}-${i}-threw`).catch(() => '') }
    all.push(r); log(`RESULT ${way} ${i}: ${short(r, 2500)}`); try { await q.killApp() } catch {} await sleep(4000)
  }
  log('RESULT verify message seen: ' + short(all.map((r) => [r.way, JSON.stringify(r).includes('verify which host')]))); process.exit(0)
}
