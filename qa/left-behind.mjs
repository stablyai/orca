// #79629: three projects, one with saved data no move can take, and a moving one with a workspace on C:
import { U, L, add, app, begin, block, cases, dlg, file, guest, hostOf, js, kill, log, look, off, openDialog, openIt, q, show, start, step, toasts, verdict } from './mv.mjs'
import { asPrerelease, moveRecords, presence } from './released.mjs'
async function three(tag, w) {
  const T = 'C:\\t' + w
  await begin(tag, w, ['one', 'two', 'bad'], () => log(q.wsl('-d', 'qarun', '-u', 'u', '--', 'bash', '-c', `mkdir -p /mnt/c/t${w}; git -C ~/${w}/one worktree add -q -b onwin /mnt/c/t${w}/onwin && git -C ~/${w}/one worktree list`)))
  const r = {}; for (const n of ['one', 'two', 'bad']) r[n] = await add(U(w, n))
  await show('BEFORE'); await kill(); log('SAVED DATA BLOCKED ' + JSON.stringify(block(tag, [r.bad.id]))); return { r, T }
}
const checks = async (tag, w, T, name) => {
  await q.leaveSettings(); const s = await show('AFTER THE MOVE')
  verdict(name + ': the other two are on the host', [L(w, 'one'), L(w, 'two')].every((p) => /wsl/.test(hostOf(s, p))) && [U(w, 'one'), U(w, 'two')].every((p) => hostOf(s, p) === 'none'), s.repos)
  verdict(name + ': the blocked one stayed here', hostOf(s, U(w, 'bad')) === 'local' && hostOf(s, L(w, 'bad')) === 'none', s.repos)
  const b = await look(U(w, 'bad')); verdict(name + ': the blocked one still opens here', !!b.found && /base bad/.test(JSON.stringify(b.text)) && b.term?.ptys > 0, b)
  const c = await look(`/mnt/c/t${w}/onwin`); verdict(name + ': the workspace on C: came along with its file tab', !!c.found && /base one/.test(JSON.stringify(c.text)), c)
  const o = await look(L(w, 'one')); verdict(name + ': a moved project opens on the host', !!o.found && /base one/.test(JSON.stringify(o.text)) && o.term?.ptys > 0, o)
}
export async function manual(tag, w) {
  const { T } = await three(tag, w); await step('start again', () => q.startApp(tag, off)); await show('LOADED WITH THE BLOCKED TAB'); await step('add host', () => q.addHost('qarun'), 300)
  const d = await openDialog(); await q.shot('dialog'); const row = d?.notMoving?.find((x) => x.text.startsWith('bad'))
  verdict('manual: the dialog lists the blocked project as not moving, with why', !!row && /saved data/.test(row.text), d?.notMoving ?? d); if (!d) return
  const m = await start(); await q.shot('result'); if (!m.done) { verdict('manual: the other projects move', false, m); return void await show('NOTHING RAN') }
  await checks(tag, w, T, 'manual'); await kill(); await step('restart', () => q.startApp(tag, off)); await q.sleep(12000); await checks(tag, w, T, 'manual, after a restart')
}
export async function auto(tag, w) {
  const { T } = await three(tag, w); asPrerelease(); await step('start, WSL hosts on, user counted as present', async () => [await q.startApp(tag, off), await q.setBridge(true)]); await step('quit', () => q.quitApp())
  await step('start, automatic moves on', () => q.startApp(tag, { ORCA_QA_WSL_AUTO_MOVE_STAGE2: 'on' })); await openIt(U(w, 'one')).catch(() => {}); let ok = false, last = Date.now()
  const seen = [], see = async (t) => { const x = await Promise.race([toasts().catch(() => null), q.sleep(4000)]); for (const y of x ?? []) if (!seen.includes(y)) { seen.push(y); log(`TOAST ${t}: ${y}`); await q.shot('toast-' + seen.length) } }
  for (const t = Date.now(); Date.now() - t < 420000 && !ok; await q.sleep(500)) { ok = (await Promise.race([js(`return g().repos.some(r=>r.path===A.p)`, { p: L(w, 'one') }).catch(() => null), q.sleep(4000)])) === true; await see('while waiting'); if (ok) log(`moved after ${Date.now() - t} ms`); else if (Date.now() - last > 90000) { last = Date.now(); await openIt(U(w, 'one')).catch(() => {}) } }
  log('MOVE RECORDS\n' + moveRecords(tag)); if (!ok) { verdict('automatic: the other projects move', false, 'no move in 7 minutes'); return void await show('NOTHING MOVED') }
  for (let i = 0; i < 20; i++) { await see('after the move'); await q.sleep(2000) }
  const n = seen.filter((x) => /stay|on this computer/i.test(x)); verdict('automatic: the notice names the blocked project once', n.length === 1 && (n[0].match(/\bbad\b/g) || []).length === 1, seen)
  await checks(tag, w, T, 'automatic')
  log('close the notice: ' + await q.click(q.rect(`[...document.querySelectorAll('[data-sonner-toast]')].find(e=>/on this computer/i.test(e.innerText))?.querySelector('button[aria-label^="Close"],[data-close-button]')`))); await q.sleep(4000); await kill()
  const from = seen.length; seen.length = 0; await step('next start, automatic moves still on', () => q.startApp(tag, { ORCA_QA_WSL_AUTO_MOVE_STAGE2: 'on' })); for (let i = 0; i < 60; i++) { await see('next start'); await q.sleep(2000) }
  verdict('automatic: the next start does not repeat the notice', from ? !seen.some((x) => /\bbad\b/.test(x)) : null, seen); await show('END')
}
export { cases }
