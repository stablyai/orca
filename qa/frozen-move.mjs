// #83085: a move to the WSL host while this test's own terminal service is suspended
import { DLG, L, U, add, begin, dlg, hostOf, js, kill, log, openDialog, openIt, press, q, show, start, state, step, toasts } from './mv.mjs'
import { answers, terminal } from './bridge-drop.mjs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
const short = (x, n = 1200) => JSON.stringify(x)?.slice(0, n)
const root = (s) => { const r = spawnSync('wsl.exe', ['-d', 'qarun', '-u', 'root', '--', 'bash', '-s'], { input: s + '\n', encoding: 'utf8', timeout: 60000, windowsHide: true }); return `${r.stdout ?? ''}${r.stderr ?? ''}`.replaceAll('\0', '').trim() }
/** every shell whose folder is one of the projects: pid, start time, folder */
const shells = (w) => root(`for p in $(pgrep -u u bash); do c=$(readlink /proc/$p/cwd); case "$c" in /home/u/${w}/*) echo "$p $(cut -d' ' -f22 /proc/$p/stat) $c";; esac; done | sort -n`)
async function one(how) {
  const w = `z${Date.now().toString(36).slice(-5)}`, tag = 'fz' + w, from = new Date().toISOString(), service = (m) => { const o = q.sh('pwsh', ['-NoProfile', '-File', join(q.here, 'freeze.ps1'), m, tag, from], 60000); log(`SERVICE ${o}`); return o }, names = ['one', 'two']; log(`##### ${how}`)
  let frozen = false; try {
    await begin(tag, w, names); for (const n of names) await add(U(w, n)); await step('add host', () => q.addHost('qarun'), 300)
    for (const n of names) { await openIt(U(w, n)); log(`terminal ${n} ` + short(await terminal())); if (!await answers()) throw new Error('SETUP: no working terminal in ' + n) } const before = shells(w); log('SHELLS before\n' + before); if (!names.every((n) => before.includes(`/${n}`))) throw new Error('SETUP: a project has no shell in the distro')
    const d = await openDialog(); if (!d) throw new Error('SETUP: no dialog'); await q.shot('dialog-' + how); const f = service('freeze'); frozen = true; if (!/found 1$/.test(f) || !/result 0/.test(f)) throw new Error('SETUP: the terminal service was not suspended')
    const born = await js('return performance.timeOrigin'), t0 = Date.now(); log('Move: ' + await press('^Move')); let last = '', ended = null
    while (Date.now() - t0 < 180000) { const s = await Promise.race([js(`const d=${DLG}||document.querySelector('[role=dialog]');return [performance.timeOrigin,d?.innerText.replace(/\\n+/g,' | ')||'(closed)']`).catch(() => null), q.sleep(4000)]); if (s && s[1] !== last) { last = s[1]; log(`  +${Date.now() - t0} ms ${last.slice(-600)}`) } if (s && (s[0] !== born || /could not pause|did not answer|Nothing was moved|Try again|\(closed\)/.test(s[1]))) { ended = Date.now() - t0; break } await q.sleep(400) }
    await q.shot('frozen-end-' + how); log('buttons ' + short((await dlg())?.buttons)); log(`RESULT ${how}: with the service suspended the move ${ended === null ? 'has not ended after 180 s' : `ended after ${ended} ms`}, dialog says ${short(last.slice(-500))}`)
    if (ended === null) { log('Cancel ' + await press('^Cancel')); await q.sleep(8000); log('after Cancel ' + short(await dlg())) } const mid = await state(); log('projects ' + short(mid.repos)); log('SHELLS while suspended\n' + shells(w)); service('look')
    service('thaw'); frozen = false; const seen = []; let prev = null; for (const t = Date.now(); Date.now() - t < 90000; await q.sleep(3000)) { const s = shells(w); if (s !== prev) { seen.push([Date.now() - t, s]); prev = s } if (ended === null) { const x = await dlg().catch(() => null); if (x && x.text !== last) { last = x.text; log(`  after the thaw +${Date.now() - t} ms ${last.slice(-400)}`) } } }
    log(`RESULT ${how}: 90 s after the service runs again: every shell still there ${before.split('\n').every((l) => prev.includes(l))}, changes ${short(seen)}`); log('projects ' + short((await state()).repos)); if (ended === null) return log('CONTROL ends here, dialog ' + short(await dlg().catch(String)) + ' toasts ' + short(await toasts()))
    if (how === 'look') { await q.esc(); await q.leaveSettings(); for (const n of names) { const c = await openIt(U(w, n)); await q.sleep(4000); const a = await answers(); await q.shot('again-' + n); log(`RESULT look: ${n} opened again, terminal answers ${a}, shells of the project ${short(shells(w).split('\n').filter((l) => l.endsWith('/' + n)))} | ${short(c)}`) } if (!await openDialog()) throw new Error('SETUP: no dialog for the second try') }
    else { const b = (await dlg())?.buttons ?? []; log('buttons now ' + short(b)) }
    const again = `^(Try again|Move)`; if (how !== 'look') { log('Try again: ' + await press('^Try again')); await q.sleep(3000); log('dialog ' + short(await dlg())) } const r = /Pausing|Moving|Checking the|Copying|Switching/.test((await dlg())?.text ?? '') ? null : await start(); void again; if (!r) await q.sleep(90000)
    await q.leaveSettings(); const s = await show('after the second try'), ok = names.map((n) => [n, hostOf(s, U(w, n)), hostOf(s, L(w, n))]); for (const n of names) { const a = await openIt(L(w, n)); await q.sleep(6000); log(`RESULT ${how}: second try, ${n}: moved ${/wsl/.test(hostOf(s, L(w, n))) && hostOf(s, U(w, n)) === 'none'}, terminal on the host answers ${await answers()} | ${short(a)}`) } log(`RESULT ${how}: hosts ${short(ok)}`); await q.shot('moved-' + how)
  } catch (e) { log('CASE THREW ' + e.stack); await q.shot('threw-' + how).catch(() => '') } finally { if (frozen) service('thaw'); await kill().catch(() => '') }
}
export async function run(...list) { for (const h of list) await one(h); process.exit(0) }
