// #83219: git worktree add and remove typed in an Orca terminal on the WSL host; nothing is clicked or asked for; then once from a shell outside Orca
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { hostProject, terminal } from './bridge-drop.mjs'
const { log, js, sleep } = q, short = (x, n = 900) => JSON.stringify(x)?.slice(0, n), VK = { ' ': [32, 'Space'], '-': [189, 'Minus'], '.': [190, 'Period'], '/': [191, 'Slash'] }
async function line(text) { const W = await q.win(); for (const c of [...text, '\r']) { const [vk, code] = c === '\r' ? [13, 'Enter'] : VK[c] ?? [c.toUpperCase().charCodeAt(0), /\d/.test(c) ? 'Digit' + c : 'Key' + c.toUpperCase()], e = { key: c === '\r' ? 'Enter' : c, code, windowsVirtualKeyCode: vk }; await W.send('Input.dispatchKeyEvent', { type: 'keyDown', text: c, unmodifiedText: c, ...e }); await W.send('Input.dispatchKeyEvent', { type: 'keyUp', ...e }); await sleep(15) } W.close() }
const inGit = (dir, n) => q.wsl('-d', 'qarun', '-u', 'u', '--', 'git', '-C', dir, 'worktree', 'list').includes('/' + n)
const shown = (n) => js(`return [...document.querySelectorAll('[data-worktree-id]')].some(e=>e.getClientRects().length&&e.dataset.worktreeId.endsWith('/'+A.n))`, { n })
/** ms from Git having done it until the sidebar row is there (or gone); null after two minutes */
async function wait(name, dir, n, want, start) {
  let git = null; for (const t = Date.now(); Date.now() - t < 20000; await sleep(200)) if (inGit(dir, n) === want) { git = Date.now(); break }
  if (!git) { log(`SETUP ${name}: Git did not do it; screen ${short(await js(`return [...document.querySelectorAll('.xterm')].filter(e=>e.offsetParent).map(e=>e.innerText.trim().slice(-400))`))}`); await q.shot(name.replace(/\W+/g, '-')); return }
  let at = null; for (const t = Date.now(); Date.now() - t < 120000; await sleep(200)) if (await shown(n) === want) { at = Date.now(); break }
  log(`RESULT ${name}: ${want ? 'in the sidebar' : 'gone from the sidebar'} ${at ? `${at - start} ms after Enter` : 'NOT within 2 minutes'}`); await q.shot(name.replace(/\W+/g, '-'))
}
export async function run() {
  app(); const id = Date.now().toString(36).slice(-4), w = 'w' + id, tag = 'nw' + id, dir = `/home/u/${w}/cw`
  try {
    const made = await hostProject(tag, w); log('linked worktrees shown ' + short(await js(`const r=g().repos.find(r=>A.id.startsWith(r.id));await g().updateRepo(r.id,{externalWorktreeVisibility:'show'});await zz(3000);return g().repos.find(x=>x.id===r.id).externalWorktreeVisibility`, { id: made.id }))); await sleep(35000); log('terminal ' + short(await terminal()))
    for (const i of [1, 2]) { const n = `new${i}${id}`; await terminal(); let t = Date.now(); await line(`git worktree add ../${n}`); await wait(`add ${i} in an Orca terminal`, dir, n, true, t); await sleep(15000); await terminal(); t = Date.now(); await line(`git worktree remove ../${n}`); await wait(`remove ${i} in an Orca terminal`, dir, n, false, t); await sleep(15000) }
    const n = `out${id}`; let t = Date.now(); log('outside Orca ' + q.wsl('-d', 'qarun', '-u', 'u', '--', 'git', '-C', dir, 'worktree', 'add', `../${n}`)); await wait('add outside Orca (known gap)', dir, n, true, t); await sleep(5000); t = Date.now(); log('outside Orca ' + q.wsl('-d', 'qarun', '-u', 'u', '--', 'git', '-C', dir, 'worktree', 'remove', `../${n}`)); await wait('remove outside Orca (known gap)', dir, n, false, t)
  } catch (e) { log('CASE THREW ' + e.stack); await q.shot('threw').catch(() => '') } finally { try { await q.killApp() } catch {} process.exit(0) }
}
