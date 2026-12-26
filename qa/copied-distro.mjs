// #84276: a distro replaced by an older copy of itself; the click that accepts it also moves the projects still on Windows. No agent
import * as q from './lib.mjs'
import { L, U, add, begin, cases, dlg, js, log, openDialog, settled, start, step, verdict } from './mv.mjs'
import { export_, replace, row, wait, ready, host } from './replaced-distro.mjs'
const W = 'copied', TAG = 'cd', J = (x, n = 1800) => JSON.stringify(x)?.slice(0, n), inside = (c) => q.wsl('-d', 'qarun', '-u', 'u', '--exec', 'bash', '-c', c + '; true').trim()
const repos = () => js(`return g().repos.map(r=>[r.path,r.executionHostId||'local'])`), at = (l, n) => l.filter(([p]) => p === L(W, n) || p.replaceAll('/', '\\') === U(W, n)).map(([p, h]) => (p === L(W, n) ? 'on the host ' + h : 'on Windows ' + h)).join(' + ') || 'gone'
const where = async () => { const l = await repos(); return { p1: at(l, 'p1'), p2: at(l, 'p2'), p3: at(l, 'p3') } }
const said = () => js(`return [...document.querySelectorAll('[role=dialog],[role=alertdialog],[data-sonner-toast]')].filter(e=>e.getClientRects().length).map(e=>e.innerText.replace(/\\n+/g,' | ').slice(0,1200))`).catch(() => [])
const accept = async (t) => {
  const r = await row(); log(`row, ${t}: ${J(r)}`); await q.shot(`${t}-row`); const c = await q.click(q.rect(`[...document.querySelectorAll('[data-settings-section="wsl-hosts"] button')].find(b=>/^Move to (the )?(\\S+ )?host/.test(b.innerText.trim())&&!b.disabled)`)); log(`Move to host ${c}`); if (!/clicked/.test(c)) throw new Error('SETUP: no "Move to host" button ' + J(r))
  const seen = new Set(); let last = ''; for (const t0 = Date.now(); Date.now() - t0 < 150000; await q.sleep(1500)) { const sec = Math.round((Date.now() - t0) / 1000); for (const x of await said()) if (!seen.has(x)) { seen.add(x); log(`  ${sec} s shown: ${x}`) } const w = J(await where().catch(() => null)); if (w !== last) { last = w; log(`  ${sec} s ${w}`) } }
  await q.shot(`${t}-after`); const after = await row(); log(`row after, ${t}: ${J(after)}`); return { shown: [...seen], row: after }
}
const again = async (t) => { await step(`start, ${t}`, () => q.startApp(TAG, { ORCA_WSL_MOVE_AUTO: '0' })); await q.sleep(20000); await wait((h) => ready(h) || /failed/.test(J(h)), 40000); log(`${t}, host ${J(await host())}, projects ${J(await where())}`) }
async function go() {
  await begin(TAG, W, ['p1', 'p2', 'p3']); for (const n of ['p1', 'p2', 'p3']) { const r = await add(U(W, n)); if (!r?.id) throw new Error('SETUP: not added ' + n) }
  const empty = `${q.tmp}\\cd-empty.tar`, copy = `${q.tmp}\\cd-copy.tar`; await step('add host', () => q.addHost('qarun'), 300)
  const d = await openDialog(); if (!d) throw new Error('SETUP: no Move dialog'); for (const n of ['p2', 'p3']) { log(`untick ${n} ` + await q.click(q.rect(`[...document.querySelectorAll('[role=dialog] [role=checkbox]')].find(c=>c.closest('li')?.innerText.trim().startsWith(${J(n)})&&c.getAttribute('aria-checked')==='true')`))); await q.sleep(900) }
  await settled(); log('dialog now ' + J(await dlg())); await start(); await q.sleep(8000); const one = await where(); log('after the first Move ' + J(one)); if (!/^on the host/.test(one.p1) || !/^on Windows/.test(one.p2) || !/^on Windows/.test(one.p3)) throw new Error('SETUP: not exactly p1 moved ' + J(one))
  await q.leaveSettings(); await q.sleep(6000); await step('quit', () => q.quitApp()); await q.killApp().catch(() => '')
  inside(`mv ~/${W}/p3 ~/p3-newer`); log('in the copy ' + inside(`ls -a ~/${W}`)); export_('copy without p3', copy); inside(`rm -rf ~/${W} ~/p3-newer; pkill -f '[o]rcad'; sleep 2; rm -rf ~/.orca ~/.orca-remote ~/.orca-server*; ls -A ~`); export_('empty one', empty)
  replace(copy, 'its older copy'); await again('copy'); const before = await where(), a = await accept('copy'), two = await where()
  verdict('copy, before the click nothing moved', J(before) === J(one), before); verdict('copy, one click: p2 moves, p1 stays on the host once', /^on the host[^+]*$/.test(two.p2) && /^on the host[^+]*$/.test(two.p1), two); verdict('copy: p3, whose folder the copy lacks, stays on Windows', /^on Windows/.test(two.p3), two); log(`RESULT copy, is the reason for p3 shown: ${/isn.t in this distro/.test(J(a))}`)
  const o = await openDialog(); await q.shot('copy-dialog'); log('RESULT dialog after it ' + J(o, 2500)); await q.esc(); await q.leaveSettings(); await q.sleep(4000); await step('quit', () => q.quitApp()); await q.killApp().catch(() => '')
  replace(empty, 'an empty one'); const e0 = inside('ls -A ~ | tr "\\n" " "'); await again('empty'); const b2 = await where(); await accept('empty'); const three = await where(), e1 = inside('ls -A ~ | tr "\\n" " "; ls -d ~/copied 2>/dev/null'); verdict('empty replacement: no project changes its place', J(b2) === J(three), [b2, three]); verdict('empty replacement: no project folder appears in it', !/copied/.test(e1), [e0, e1])
}
export async function run() { await cases(['a distro replaced by its older copy, then by an empty one', go]) }
