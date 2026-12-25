// #83142: Orca's own move waits while a phone reaches this computer through another one. Two made-up rows in this profile's device list, no phone, nothing paired, nothing sent
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { begin, kill, page, paths, quit, record, use, watch } from './settle.mjs'
import { openDialog, start as pressMove } from './mv.mjs'
import { answers } from './bridge-drop.mjs'
import { breakpoint } from './main-breakpoint.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const { step, log, js, mainJs, sleep } = q, ON = { ORCA_QA_WSL_AUTO_MOVE_STAGE2: 'on' }, off = { ORCA_WSL_MOVE_AUTO: '0' }, DAY = 86400000, short = (x, n = 1500) => JSON.stringify(x)?.slice(0, n), LINE = /Phones connected through another computer won.t see these projects after the move\./
const hash = () => createHash('sha256').update(randomUUID()).digest('hex')
function rows(dir, seen) { const f = join(dir, 'orca-devices.json'), have = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : []; const at = Date.now() - seen; writeFileSync(f, JSON.stringify([...have, { deviceId: 'qa-other-computer', name: 'QA other computer', tokenHash: hash(), scope: 'runtime', pairedAt: at - 60000, lastSeenAt: Date.now(), pairingReach: 'network' }, { deviceId: 'qa-phone', name: 'QA phone', tokenHash: hash(), scope: 'mobile', pairedAt: at - 60000, lastSeenAt: at, pairingReach: 'network', parentDeviceId: 'qa-other-computer', phoneKey: 'qa-phone-key' }])); log(`device rows written, there were ${have.length} before, the phone last seen ${Math.round(seen / DAY)} days ago`) }
const listed = (dir) => { try { return JSON.parse(readFileSync(join(dir, 'orca-devices.json'), 'utf8')).map((d) => [d.deviceId, d.scope, d.parentDeviceId ?? null, new Date(d.lastSeenAt).toISOString()]) } catch (e) { return e.code ?? e.message } }
/** a breakpoint that never stops, on the line that reports a waiting move: notes what would be reported, before any consent check */
const listen = () => breakpoint(/\w+\(\s*["'`]wsl_move_orchestrator["'`]\s*,\s*([\w$]+)\s*\)/, (m) => `((globalThis.__qaMoveEvents??=[]).push([new Date().toISOString().slice(11,23),JSON.stringify(${m[1]})]),false)`)
const events = () => mainJs(`return (globalThis.__qaMoveEvents??[]).map(x=>x.join(' '))`).catch(String)
const startON = async (tag, name) => { let port = q.CDP; const p = q.startApp(tag, ON); for (let i = 0; i < 100 && q.CDP === port; i++) await sleep(100); const ws = await listen(); log(`${name}: ${await p}`); return ws }
async function prepare(tag, w, seen) { use(q.root); await begin(tag, w); const dir = await mainJs(`return require('electron').app.getPath('userData')`); log(`profile ${dir}, device list ${short(listed(dir))}`); await quit(); if (seen !== null) rows(dir, seen); return dir }
const auto = async (tag, w, dir, name, ms) => { const ws = await startON(tag, name), t0 = Date.now(); log('device list ' + short(listed(dir))); await openIt(paths(w)[0]).catch(String); const moved = await watch(tag, w, ms, (m) => m); log(`RESULT ${name}: moved by itself ${moved}${moved ? ` after ${Math.round((Date.now() - t0) / 1000)} s` : ` within ${ms / 1000} s`}; reported ${short(await events())}`); await q.shot(name.replace(/\W+/g, '-')); return { moved, ws } }
const cases = {
  async none(tag, w) { const dir = await prepare(tag, w, null); (await auto(tag, w, dir, 'control, no row', 420000)).ws?.close() },
  async old(tag, w) { const dir = await prepare(tag, w, 31 * DAY); (await auto(tag, w, dir, 'row last seen 31 days ago', 420000)).ws?.close() },
  async manual(tag, w) { const dir = await prepare(tag, w, 0); await step('start, automatic moves off', () => q.startApp(tag, off)); log('device list ' + short(listed(dir))); const d = await openDialog(); await js(`[...document.querySelectorAll('[role=dialog] *')].find(e=>!e.children.length&&/Phones connected through/.test(e.textContent))?.scrollIntoView({block:'center'});return 1`); await sleep(800); await q.shot('preview-line'); log(`RESULT manual: the preview shows the line ${LINE.test(d?.text ?? '')} | ${short(d?.text)}`); if (!d) throw new Error('SETUP: no dialog'); await pressMove(); await q.leaveSettings(); await sleep(5000); const o = await openIt(paths(w)[1]).catch(String); await sleep(5000); log(`RESULT manual: moved ${o?.path === paths(w)[1]}, terminal on the host answers ${await answers()} | ${short(await page())}`); await q.shot('manual-moved') },
  async holds(tag, w) {
    const dir = await prepare(tag, w, 0), a = await auto(tag, w, dir, 'row seen now', 480000); if (a.moved) return a.ws?.close()
    await openIt(paths(w)[0]); log(`RESULT row seen now: the project still opens here and its terminal answers ${await answers()} | ${short(record(tag))}`); a.ws?.close(); await quit(); for (let i = 0; i < 4; i++) { await step('stop the distro, wait 20 s', () => q.stopDistro('qarun')); if (!q.running().includes('qarun')) break } if (q.running().includes('qarun')) log('SETUP: the distro does not stay stopped, that part not run')
    else { const ws = await startON(tag, 'start with the distro stopped'); let first = null; for (const t = Date.now(); Date.now() - t < 360000; await sleep(1000)) if (q.running().includes('qarun')) { first = Math.round((Date.now() - t) / 1000); break } log(`RESULT row seen now, distro stopped: ${first === null ? 'it stays stopped for 6 min' : `it runs after ${first} s`}; reported ${short(await events())}`); ws?.close(); await quit() }
    q.hold('qarun'); const b = await auto(tag, w, dir, 'row seen now, next start', 60000); if (b.moved) return b.ws?.close()
    log('phone removed in this Orca ' + short(await js(`return await window.api.mobile.revokeDevice({deviceId:'qa-phone'})`).catch(String)) + ', list ' + short(listed(dir))); const t0 = Date.now(), moved = await watch(tag, w, 780000, (m) => m, true); log(`RESULT row removed while waiting: moved by itself without a restart ${moved}, ${Math.round((Date.now() - t0) / 1000)} s after the removal; reported ${short(await events())}`); await q.shot('after-removal'); if (!moved) { b.ws?.close(); await quit(); const c = await auto(tag, w, dir, 'row removed, after a restart', 420000); return c.ws?.close() } b.ws?.close()
  }
}
export async function run(...list) { app(); let i = 0; for (const n of list) { const id = `${++i}${Date.now().toString(36).slice(-4)}`; log(`##### ${n}`); try { await cases[n]('rp' + id, 'p' + id) } catch (e) { log('CASE THREW ' + e.stack); await q.shot('threw').catch(() => '') } try { await kill() } catch {} } process.exit(0) }
