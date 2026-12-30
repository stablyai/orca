// #95902: Orca sets up the host by itself and the distro is stopped from outside in the middle of a set-up command
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { verdict } from './mv.mjs'
import { paths } from './settle.mjs'
import * as N from './no-node.mjs'
const { step, log, sleep } = q, { D, J, root } = N, up = () => q.running().split(',').includes(D), iso = (x) => new Date(x).toISOString().slice(11, 23)
const lines = (f) => (existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)] } catch { return [] } }) : [])
const raw = (tag) => q.stateFiles(tag).filter((f) => /orchestrator.*\.json$|setup-failures\.json$/i.test(f)).map((f) => f.split(/[\\/]/).pop() + ' ' + readFileSync(f, 'utf8').replace(/\s*\n\s*/g, '')).join('\n'), failing = (tag) => raw(tag).match(/"failing":\s*\{[^}]*\}/g) ?? []
const appLog = (tag, n) => readdirSync(q.out).filter((f) => f.startsWith('app-' + tag)).flatMap((f) => readFileSync(join(q.out, f), 'utf8').split('\n')).filter((l) => /wsl/i.test(l)).slice(-n).map((l) => l.slice(0, 500)).join('\n')
/** a stand-in in front of the real program: the first call that names .orca-remote waits 90 s, once, while /opt/qa-arm exists */
const standIn = (p, end = 'sleep 90') => root(`real=$(PATH=/usr/bin:/bin command -v ${p}); mkdir -p /opt/qa; chmod 777 /opt/qa; rm -f /opt/qa/*; cat > /usr/local/bin/${p} <<X
#!/bin/sh
if [ -e /opt/qa/arm ]; then case "\\$PWD \\$* " in ${p === 'sha256sum' ? '*" -c "*' : '*.orca-remote*'}) rm -f /opt/qa/arm; echo "\\$(date +%s) \\$*" > /opt/qa/hit; ${end};; esac; fi
exec $real "\\$@"
X
chmod 755 /usr/local/bin/${p}; touch /opt/qa/arm; chmod 666 /opt/qa/arm; cat /usr/local/bin/${p}; su u -c 'command -v ${p}'`)
const say = (x, from) => (x.start ? `CALL ${iso(x.t)} (${x.t - from} ms) ${x.a.slice(0, 300)}${x.t > from ? '\n' + x.s : ''}` : `EXIT ${iso(x.t)} (${x.t - from} ms) code ${x.code} signal ${x.signal} ran ${x.t - x.began} ms, stderr ${J(x.err)} ${x.a.slice(0, 160)}`)
/** waits for the stand-in to be reached, stops the distro there, and watches it for `watch` ms without touching it */
async function cutOff(t, tag, exits, ms, watch, counted = false) {
  const t0 = Date.now(); let hit = ''; while (Date.now() - t0 < ms && !hit) { await sleep(1000); hit = root('cat /opt/qa/hit 2>/dev/null || true').trim() }
  log(`${t} HIT after ${Date.now() - t0} ms: ${J(hit, 600)}; ${N.states(tag)}`); if (!hit) { log('app\n' + appLog(tag, 40)); for (const x of exits().filter((x) => x.t > t0).slice(-25)) log(say(x, t0)); verdict(`${t}: a set-up command was under way`, null, N.states(tag)); return null }
  await sleep(1500); const all = exits(), pending = all.filter((x) => x.start && !all.some((y) => y.pid === x.pid && y.began === x.t)); log('UNDER WAY ' + pending.map((x) => `${x.pid} since ${iso(x.t)} ${x.a.slice(0, 260)}`).join('\n'))
  const cut = Date.now(); log(`STOP ${iso(cut)} ${globalThis.SHUTDOWN ? q.wsl('--shutdown') : q.wsl('--terminate', D)}, took ${Date.now() - cut} ms`); const ended = Date.now(); let woke = null, last = '', gone = null
  while (Date.now() - ended < watch) { const r = up(); if (!r) gone ??= Date.now() - ended; if (r && gone !== null && woke === null) { woke = Date.now() - ended; log(`RUNNING AGAIN ${woke} ms after the stop`) } const s = J([r, N.states(tag), failing(tag)], 1500); if (s !== last) { last = s; log(`+${Date.now() - ended} ms ${s}`) } await sleep(700) }
  const after = exits().filter((x) => x.t >= cut - 200); for (const x of after.slice(0, 40)) log(say(x, ended))
  const codes = after.filter((x) => !x.start && x.began < cut).map((x) => x.code), starts = after.filter((x) => x.start && x.t > ended); log('app\n' + appLog(tag, 40)); log('RECORD ' + raw(tag).slice(0, 3000)); await q.shot(t.replace(/\W+/g, '-') + '-stopped')
  verdict(`${t}: the cut command's exit code is known`, codes.length ? true : null, codes); const f = failing(tag); verdict(`${t}: ${counted ? 'one failure' : 'no failure'} is counted`, codes.length ? (counted ? /"tries":\s*1\b/.test(f.join()) && /"retries":\s*1\b/.test(raw(tag)) : !/"(re)?tries":\s*[1-9]/.test(raw(tag))) : null, [f, N.states(tag).slice(0, 200)])
  verdict(`${t}: nothing starts the distro in ${Math.round(watch / 1000)} s`, gone === null ? null : woke === null, { goneAfterMs: gone, wokeAfterMs: woke, calls: starts.length }); return { ended }
}
const userStarts = (arm) => { const b = Date.now(); if (up()) log('NOTE the distro runs already before the user starts it'); q.hold(D); log(`the user starts the distro ${iso(b)} ${arm ? root('rm -f /opt/qa/hit; touch /opt/qa/arm; chmod 666 /opt/qa/arm; ls /opt/qa') : ''}`); return b }
async function one(name, tag, w) {
  const twice = name === 'twice', program = ['twice', 'fail', 'shutdown'].includes(name) ? 'sha256sum' : name; globalThis.SHUTDOWN = name === 'shutdown'; const t = twice ? 'first stop' : `stopped during ${program}`, trace = join(q.out, `trace-${tag}.jsonl`), exits = () => lines(trace + '.exits'), [, L] = paths(w)
  await N.prepare(tag, w); log('STAND-IN\n' + standIn(program, name === 'fail' ? 'exit 1' : undefined))
  await N.again('start, Orca moves by itself', tag, { ...N.AUTO, QA_PRELOAD: join(q.here, 'exit-codes.cjs'), QA_TRACE: trace })
  if (name === 'fail') {
    const t0 = Date.now(); let hit = null, seen = null; while (Date.now() - t0 < 420000 && !seen) { if (!hit && root('cat /opt/qa/hit 2>/dev/null || true').trim()) { hit = Date.now(); log(`HIT ${iso(hit)}`) } if (hit && (failing(tag).length || Date.now() - hit > 60000)) seen = Date.now(); await sleep(500) }
    log('RECORD ' + raw(tag).slice(0, 3000)); const f = failing(tag); log(`counted at most ${hit && seen - hit} ms after the failure was seen, distro runs ${up()}`); for (const x of exits().filter((x) => hit && !x.start && Math.abs(x.t - hit) < 8000)) log(say(x, hit)); verdict('an ordinary failure while the distro runs: it is counted once', hit ? /"tries":\s*1\b/.test(f.join()) && /"retries":\s*1\b/.test(raw(tag)) : null, f)
    const r = await N.follow('after an ordinary failure', tag, 600000, () => N.onHost(L)); verdict('an ordinary failure while the distro runs: the next try moves the project', r.hit !== null, { seconds: r.hit }); await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); return
  }
  if (!await cutOff(t, tag, exits, 420000, twice ? 60000 : 400000)) return
  if (!twice) {
    userStarts(false); const r = await N.follow(`${t}, distro started again`, tag, 900000, () => N.onHost(L)); log(`RECORD ${raw(tag).slice(0, 2500)}\nfailing ${J(failing(tag))}\napp\n${appLog(tag, 30)}`); verdict(`${t}: the set-up goes on after the start`, r.hit !== null, { seconds: r.hit }); if (r.hit !== null) await N.moved(t, tag, w)
  } else {
    userStarts(true); const c = await cutOff('second stop', tag, exits, 600000, 60000, true); if (!c) return
    const b = userStarts(false), t1 = Date.now(); await N.follow('after the second stop', tag, 2160000, () => N.onHost(L)); const next = exits().find((x) => x.start && x.t > t1 && /orca-remote/.test(x.a)); log(next ? say(next, c.ended) : 'no further set-up call'); log(`RECORD ${raw(tag).slice(0, 2500)}`)
    log('NEXT SET-UP ' + J({ afterStopS: next ? Math.round((next.t - c.ended) / 1000) : null, afterStartS: next ? Math.round((next.t - b) / 1000) : null })); verdict('second stop: the project moves in the end', await N.onHost(L), {})
  }
  await step('quit', () => q.quitApp()); await q.killApp().catch(() => '')
}
export async function run(...names) { app(); let i = 0; for (const n of names) { const id = `${++i}${Date.now().toString(36).slice(-4)}`; log(`##### ${n}`); try { await one(n, 'cs' + id, 'c' + id) } catch (e) { verdict(n, null, String(e.stack).slice(0, 900)); await q.shot('threw-' + n).catch(() => '') } } }
