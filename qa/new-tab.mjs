// a new terminal the way a user makes one: + and the terminal icon in the menu's action row, found by its own mark, not by place
import * as q from './lib.mjs'
const { js, log, sleep } = q, J = (x) => JSON.stringify(x)
export const PLUS = `[...document.querySelectorAll('button[aria-label="New tab"]')].find(e=>e.getClientRects().length)`
export const ICON = `[...document.querySelectorAll('button[data-create-row-item="terminal"]')].find(e=>e.getClientRects().length)`
const all = () => js(`const s=g(),id=s.activeWorktreeId;return {terminals:(s.tabsByWorktree[id]||[]).map(t=>t.id),tabs:(s.unifiedTabsByWorktree[id]||[]).map(t=>[t.id,t.contentType,t.label,t.entityId])}`)
/** the id of the one new terminal tab, or null; everything else that appeared is written down */
export async function newTerminal(name) {
  const b = await all(), plus = await q.click(q.rect(PLUS)); await sleep(1500); await q.shot(`${name}-menu`.replace(/\W+/g, '-')); const icons = await js(`return [...document.querySelectorAll('button[data-create-row-item]')].filter(e=>e.getClientRects().length).map(e=>[e.dataset.createRowItem,e.getAttribute('aria-label')])`), c = await q.click(q.rect(ICON)).catch(String); await sleep(5000)
  const a = await all(), made = a.terminals.filter((x) => !b.terminals.includes(x)), tabs = a.tabs.filter(([x]) => !b.tabs.some(([y]) => x === y)); await q.shot(`${name}-made`.replace(/\W+/g, '-')); log(`${name}: + ${plus}, icons ${J(icons)}, terminal icon ${c}, new terminals ${J(made)}, new tabs ${J(tabs)}`)
  return made.length === 1 && tabs.length === 1 && tabs[0][1] === 'terminal' ? made[0] : null }
/** 1440x900 without showing or focusing the window */
export async function wide() { const r = await q.mainJs(`const w=require('electron').BrowserWindow.getAllWindows()[0];w.setContentSize(1440,900);return w.getContentSize()`).catch(String); await sleep(1500); log(`window ${J(r)}, page ${J(await js('return [innerWidth,innerHeight]'))}`) }
