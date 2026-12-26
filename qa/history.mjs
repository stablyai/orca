import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
/** every saved terminal of a profile: how it ended, its folder, how often its files hold the marker */
export function histories(tag, marker) {
  const list = [], walk = (d) => { let l; try { l = readdirSync(d, { withFileTypes: true }) } catch { return } if (l.some((e) => e.name === 'meta.json') && /terminal-history/.test(d)) { const o = { id: d.slice(-70), files: l.map((e) => e.name) }; try { const m = JSON.parse(readFileSync(join(d, 'meta.json'), 'utf8')); Object.assign(o, { endedAt: m.endedAt, cwd: m.cwd, keys: Object.keys(m).join() }) } catch (e) { o.meta = String(e) } for (const e of l) try { const f = join(d, e.name), n = readFileSync(f, 'latin1').split(marker).length - 1; if (n) (o.marker ??= {})[e.name] = [n, statSync(f).size] } catch {} list.push(o) } for (const e of l) if (e.isDirectory()) walk(join(d, e.name)) }
  for (const r of ['ud', 'home']) walk(join(q.tmp, `${r}-${tag}`)); return list
}
export const logHistories = (when, tag, marker) => q.log(`HISTORY ${when}: ` + JSON.stringify(histories(tag, marker)).slice(0, 5000))

/** the terminals of a project in main's saved session (asked over IPC, not the window's copy) */
export async function logMainSession(when, needle) {
  const r = await q.js(`const ids=[undefined,'local',...(await window.api.runtimeEnvironments.list().catch(()=>[])).map(e=>'runtime:'+(e.id??e.environmentId))],o={};for(const h of ids){const s=await window.api.session.get(h).catch(e=>String(e.message));if(!s||typeof s!=='object'){o[h]=s;continue}o[h??'default']=Object.entries(s.tabsByWorktree||{}).filter(([k])=>k.replaceAll('\\\\','/').includes(A.n)).map(([k,l])=>[k.slice(-40),l.map(t=>({tab:t.id.slice(0,8),ptyId:t.ptyId??null,panes:s.terminalLayoutsByTabId?.[t.id]?.ptyIdsByLeafId??null,buffers:Object.values(s.terminalLayoutsByTabId?.[t.id]?.buffersByLeafId??{}).map(b=>String(b).length)}))])}return o`, { n: needle }).catch(String); q.log(`MAIN SESSION ${when}: ` + JSON.stringify(r)?.slice(0, 4000))
}
/** Quit as a user does it; Save is answered when Orca asks about unsaved text */
export async function endNormally() {
  let ended = false; const quit = q.quitApp().catch(String).then((x) => { ended = true; return x })
  for (let i = 0; i < 40 && !ended; i++) { await q.sleep(1500); const c = await Promise.race([q.js(`const b=[...document.querySelectorAll('[role=dialog] button,[role=alertdialog] button')].find(b=>/^Save$/.test(b.innerText.trim())&&!b.disabled);if(!b)return null;b.click();return 'Save'`).catch(() => null), q.sleep(4000)]); if (c) q.log('unsaved text at Quit: ' + c) }
  q.log('ended by a normal quit: ' + String(await quit).slice(0, 80))
}
