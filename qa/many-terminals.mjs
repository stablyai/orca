// how fast do several restored terminals open on C: and on a network drive?
import * as q from './lib.mjs'
import { app, content, map } from './repoint.mjs'
const { step, log, js } = q, SHARE = '\\\\localhost\\qadecoy', n = 5
const open = (p) => js(`const w=Object.values(g().worktreesByRepo).flat().find(w=>w.path===A.p);if(!w)return 'none';g().setActiveView('terminal');g().setActiveWorktree(w.id);await zz(3000);return w.id`, { p })
const state = (id) => js(`const T=g().tabsByWorktree[A.id]||[];return {tabs:T.length,live:T.filter(t=>(g().ptyIdsByTabId[t.id]||[]).length).length,shown:[...document.querySelectorAll('.xterm')].filter(e=>e.offsetParent).map(e=>(e.innerText.match(/PS [^\\n]*>/)||[''])[0])}`, { id })
export async function run({ starts = 4 } = {}) {
  app(); content('frf', 'fzf'); map.net(SHARE); log('R: ' + q.letter('R')); const sum = []
  for (const [name, path] of [['C:', 'C:\\decoy\\home\\u\\w4\\fzf'], ['R: on a Windows share', 'R:\\home\\u\\w4\\frf']]) {
    const tag = 'many' + sum.length; await step('start app', () => q.startApp(tag)); await step('settings', q.basics); await step('add ' + path, () => q.addProject(path, 'folder'), 400)
    const id = await step('open', () => open(path)); await step(`${n} more terminals`, () => js(`for(let i=0;i<A.n;i++){g().createTab(A.id);await zz(2500)}return g().tabsByWorktree[A.id].length`, { id, n })); log(JSON.stringify(await state(id))); await step('quit', () => q.quitApp())
    for (let i = 0; i < starts; i++) {
      q.cmd('taskkill /F /T /IM electron.exe & taskkill /F /IM OpenConsole.exe'); await q.sleep(4000)
      const t = Date.now(); await q.startApp(tag); const up = Date.now() - t; let first = 0, s = null
      while (Date.now() - t < 60000) { try { s = await state(id) } catch { s = null } if (s?.shown?.some(Boolean)) { first = Date.now() - t; break } await q.sleep(50) }
      const times = []; for (let k = 0; k < (s?.tabs ?? 0); k++) { const c = Date.now(); await js(`const t=g().tabsByWorktree[A.id][A.k];g().setActiveTab(t.id);return 1`, { id, k }); let ok = false; while (Date.now() - c < 20000 && !(ok = (await state(id)).shown.some(Boolean))) await q.sleep(30); times.push(ok ? Date.now() - c : 'NO PROMPT') }
      const r = `${name} start ${i + 1}: page ${up} ms, first prompt ${first || 'NONE'} ms, then each tab ${times.join('/')} ms, ${JSON.stringify(await state(id)).slice(0, 200)}`; sum.push(r); log(r); if (!i) await q.shot('many-' + name[0]); await q.quitApp()
    }
  }
  log('SUMMARY\n' + sum.join('\n')); map.none('R'); process.exit(0)
}
