// Orca restarts itself with an unsaved file open (#83364, #84070): does the old process go, does one new Orca come up and stay, is anything asked.
// A dev build ends when its parent ends; without a parent pid that watch is off, so the restarted Orca can live.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
const { log, js, sleep } = q, J = (value, n = 1500) => JSON.stringify(value)?.slice(0, n)
export function noParent() {
  const file = join(q.tmp, 'no-parent.cjs').replace(/\\/g, '/')
  writeFileSync(file, `if (process.versions.electron && !process.argv.some((a) => a.startsWith('--type='))) Object.defineProperty(process, 'ppid', { get: () => 0 })\n`)
  return { NODE_OPTIONS: `--require=${file}` }
}
const within = (work, ms) => Promise.race([work.catch(() => null), sleep(ms).then(() => null)])
const owner = () => within(q.mainJs(`return [process.pid,process.ppid,Math.round(process.uptime()),require('electron').BrowserWindow.getAllWindows().length]`), 4000)
const lives = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
export const drafts = () => q.eachWindow(`return (g().openFiles||[]).filter(f=>f.isDirty).map(f=>[f.filePath,g().editorDrafts?.[f.id]??null])`).catch(String)
/** moves the a.txt tab in front into a window of its own */
export async function toSecondWindow() {
  const at = await js(q.rect(`[...document.querySelectorAll('[data-tab-id]')].find(e=>e.offsetParent&&/a\\.txt/.test(e.innerText))`)); if (!Array.isArray(at)) throw new Error('SETUP: no a.txt tab')
  const window = await q.win(); for (const type of ['mousePressed', 'mouseReleased']) await window.send('Input.dispatchMouseEvent', { type, x: at[0], y: at[1], button: 'right', clickCount: 1 }); window.close(); await sleep(1500)
  log('Move to New Window ' + await q.click(q.rect(`[...document.querySelectorAll('[role=menuitem]')].find(e=>e.offsetParent&&/^Move to New Window/.test(e.innerText.trim()))`))); await sleep(15000)
  const now = await drafts(); log('unsaved texts by window ' + J(now)); if (!Array.isArray(now) || !now.some(([key, list]) => key !== 'main' && list?.length) || now.some(([key, list]) => key === 'main' && list?.length)) throw new Error('SETUP: the unsaved file is not only in the second window')
}
/** ask() starts the restart and returns its answer; phase() is the journal's phase, `mark` the one it has before the restart works on it */
export async function watchRestart({ title, ask, phase, mark, done }) {
  const was = Number(readFileSync(join(q.tmp, 'app.pid'), 'utf8')), first = await owner(); log(`old Orca ${was}, its main process says [pid, ppid, uptime, windows] ${J(first)}`)
  if (first?.[0] !== was || first[1] !== 0) throw new Error('SETUP: the parent pid is not hidden')
  const answer = await ask(), t = Date.now(), at = {}, seen = [], asked = new Set(); let fresh = null, shown = false
  const note = (key) => { at[key] ??= Date.now() - t }
  while (Date.now() - t < 150000) {
    const now = phase(), old = lives(was); if (now && now !== 'unreadable' && now !== seen.at(-1)?.[1]) seen.push([Date.now() - t, now, old ? 'old Orca alive' : 'old Orca gone'])
    if (!old) note('gone'); if (now && now !== 'unreadable' && now !== mark) { if (!at.left) at.aliveThen = old; note('left') } if (now === done) note('done')
    if (old) {
      const said = await within(q.eachWindow(`return [...document.querySelectorAll('[role=dialog],[role=alertdialog]')].filter(e=>e.getClientRects().length).map(e=>e.innerText.replace(/\\n+/g,' | ').slice(0,400))`), 3000)
      for (const [key, list] of Array.isArray(said) ? said : []) for (const text of Array.isArray(list) ? list : []) asked.add(`${key}: ${text}`)
      if (Date.now() - t > 10000 && !shown) { shown = true; await q.openAfterQuit(10) }
      if (asked.size && Date.now() - t > 40000) break
    } else if (!fresh) { q.dropFocus(); const who = await owner(); if (who && who[0] !== was && who[3]) { fresh = who; note('up') } } else if (at.done !== undefined) break
    await sleep(250)
  }
  let stays = null; if (fresh) { await sleep(25000); const again = await owner(); stays = again?.[0] === fresh[0] && Array.isArray(await within(js('return [document.title]'), 8000)) }
  const said = [...asked].filter((text) => /save|unsaved/i.test(text)); await q.shot(`${title}-end`.replace(/\W+/g, '-')).catch(() => '')
  log(`${title}: answer ${J(answer)}; ms after it ${J(at)}; journal ${J(seen)}; new Orca ${J(fresh)}; dialogs ${J([...asked], 3000)}`)
  return { answer, fresh, said, checks: { 'no question about unsaved files': !said.length, 'the old Orca ends': at.gone !== undefined, 'the old Orca is gone before the journal goes on': at.left !== undefined && at.aliveThen === false, 'a new Orca comes up by itself': !!fresh, 'it stays and its page answers': stays === true, 'the journal is finished without help': at.done !== undefined } }
}
