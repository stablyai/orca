// A set-up whose reused shell hangs after "ready": is a read asked again on its own wsl.exe, is a change never started twice, does a stopped distro stay stopped; and a freeze of Orca as a stand-in for PC sleep
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
const appPid = () => Number(readFileSync(join(q.tmp, 'app.pid'), 'utf8'))
import { verdict } from './mv.mjs'
import { paths } from './settle.mjs'
import * as N from './no-node.mjs'
import { family, quiet } from './stop-ends.mjs'
const { step, log, js, sleep } = q, { D, J, root } = N, up = () => q.running().split(',').includes(D), iso = (x) => new Date(x).toISOString().slice(11, 23), LINE = /A read got no answer in a reused shell/
const lines = (f) => (existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)] } catch { return [] } }) : [])
const appLog = (tag) => readdirSync(q.out).filter((f) => f.startsWith('app-' + tag)).flatMap((f) => readFileSync(join(q.out, f), 'utf8').split('\n')), second = (tag) => appLog(tag).filter((l) => LINE.test(l)).length
/** one-shot, as root in the distro: stops the oldest reused shell `s` seconds after its scratch folder is there, or (s = 'busy2') the shell that runs the third command seen, so that this command's answer never comes */
function watcher(s) {
  const w = { stopped: null, out: '' }, c = spawn('wsl.exe', ['-d', D, '-u', 'root', '--exec', 'bash', '-s'], { windowsHide: true })
  c.stdin.end(/^busy/.test(s) ? `n=0; while :; do for o in /tmp/orca-wsl-exec.*/o; do [ -e "$o" ] || continue; for p in $(pgrep -f '[o]rca-wsl-exec-loop'); do k=; read -r k _ < /proc/$p/task/$p/children 2>/dev/null; [ -n "$k" ] || continue; if [ $n -lt ${String(s).slice(4)} ]; then n=$((n+1)); sleep 0.15; break; fi; kill -STOP $p; echo "stopped $p"; tr '\\0' ' ' < /proc/$k/cmdline | cut -c1-900; for i in 1 2 3; do sleep 0.3; ls -la "$(dirname "$o")" 2>&1 | tail -n +4; done; exit; done; done; done\n` : `while :; do p=$(pgrep -o -f '[o]rca-wsl-exec-loop'); [ -n "$p" ] && ls -d /tmp/orca-wsl-exec.* >/dev/null 2>&1 && { sleep ${s}; kill -STOP $p; echo "stopped $p"; ps -eo pid,ppid,stat,args | grep -v 'grep\\|bash -s' | grep -A3 "^ *$p " | cut -c1-200; pgrep -P $p | while read k; do tr '\\0' ' ' < /proc/$k/cmdline | cut -c1-600; done; break; }; sleep 0.02; done\n`)
  c.stdout.on('data', (d) => { w.out += d; if (/stopped \d+/.test(w.out)) w.stopped ??= Date.now() }); c.on('exit', () => { w.ended = Date.now() }); w.kill = () => c.kill(); return w
}
const calls = (f, from, to = Infinity) => lines(f + '.exits').filter((x) => !x.write && !x.answered && x.t >= from && x.t <= to)
const print = (t, l, from) => log(`${t}\n` + l.slice(0, 60).map((x) => (x.start ? `START ${iso(x.t)} (${x.t - from} ms) ${x.pid} ${x.a.slice(33, 330).replace(/\s*\n\s*/g, ' ; ')}` : `EXIT ${iso(x.t)} (${x.t - from} ms) ${x.pid} code ${x.code} ran ${x.t - x.began} ms`)).join('\n'))
async function begin(tag, w, auto) {
  const trace = join(q.out, `trace-${tag}.jsonl`), env = { QA_PRELOAD: join(q.here, 'exit-codes.cjs'), QA_TRACE: trace }; await N.prepare(tag, w)
  if (!auto) { await N.again('start with the recorder', tag, { ...N.OFF, ...env }); await sleep(15000); await step('WSL hosts on', () => js(`await g().updateSettings({experimentalWslHosts:true});await zz(1500);return 1`)) }
  root('rm -rf /tmp/orca-wsl-exec.*; pkill -9 -f orca-wsl-exec-loop'); return { trace, env }
}
const add = () => { const o = { t: Date.now(), r: null }; q.addHost(D).then((r) => { o.r = r; o.end = Date.now() }).catch((e) => { o.r = 'ERR ' + e; o.end = Date.now() }); return o }
const ok = (o) => /ready/.test(J(o.r?.st))
const end = async () => { await step('quit', () => q.quitApp()); await q.killApp().catch(() => '') }
async function hang(tag, w, s) {
  const t = /^busy/.test(s) ? `A hang in command ${Number(String(s).slice(4)) + 1}` : `A hang ${s} s after ready`, { trace } = await begin(tag, w), v = watcher(s), o = add(); while (!o.end && Date.now() - o.t < 240000) await sleep(500)
  log(`${t}: watcher ${v.out.trim()} at ${v.stopped && iso(v.stopped)}; set-up ${o.end ? o.end - o.t : 'not over after 240000'} ms ${J(o.r, 900)}`); v.kill(); const n = second(tag), l = appLog(tag).filter((x) => /wsl/i.test(x)).slice(-15).join('\n'); log('app\n' + l); if (v.stopped) print('wsl.exe calls after the stop', calls(trace, v.stopped - 1500), v.stopped)
  log('left in the distro ' + root(`ps -eo pid,ppid,stat,etimes,args | grep '[o]rca-wsl-exec-loop' | cut -c1-120; ls -d /tmp/orca-wsl-exec.* 2>/dev/null; pkill -CONT -f orca-wsl-exec-loop; sleep 1; pkill -f orca-wsl-exec-loop`))
  const shape = (x) => x.a.replace(/__ORCA\w+|[0-9a-f]{12,}|-[0-9a-f-]{16,}/g, 'X').slice(0, 400), direct = v.stopped ? calls(trace, v.stopped).filter((x) => x.start && !/orca-wsl-exec-loop|m="\$1"/.test(x.a)) : [], twice = [...new Set(direct.map(shape))].map((k) => [direct.filter((x) => shape(x) === k).length, k.slice(33, 160)]).filter((x) => x[0] > 1)
  log(`same command more than once ${J(twice, 1500)}`); verdict(`${t}: the set-up succeeds`, v.stopped ? ok(o) : null, { secondTryLines: n, ms: o.end - o.t }); verdict(`${t}: the second-try line is in the log`, v.stopped && n ? true : null, n); await end()
}
async function stopped(tag, w, auto, s = 0.2) {
  const t = `B hang, then the distro is stopped, ${auto ? 'automatic' : 'by a click'}${s === 0.2 ? '' : ', command ' + (Number(s.slice(4)) + 1)}`, { trace, env } = await begin(tag, w, auto), v = watcher(s); let o = null
  if (auto) await N.again('start, Orca moves by itself', tag, { ...N.AUTO, ...env }); else o = add()
  const t0 = Date.now(); while (!v.stopped && Date.now() - t0 < 300000) await sleep(100); if (!v.stopped) { v.kill(); verdict(`${t}: a reused shell was stopped`, null, N.states(tag)); return end() }
  while (Date.now() - v.stopped < 5000) await sleep(50); v.kill(); log(`watcher ${v.out.trim()}`); const c = Date.now(); log(`STOP ${iso(c)} ${q.wsl('--terminate', D)}`); const e = Date.now(); let gone = null, woke = null
  while (Date.now() - e < 185000) { const r = up(); if (!r) gone ??= Date.now() - e; if (r && gone !== null && woke === null) { woke = Date.now() - e; log(`RUNNING AGAIN after ${woke} ms`) } await sleep(700) }
  print('wsl.exe calls from the hang on', calls(trace, v.stopped), e); const starts = calls(trace, e + 1).filter((x) => x.start && !/--terminate/.test(x.a)); for (const x of starts.slice(0, 6)) log(`CALLER ${iso(x.t)}\n${x.s}`); log(`set-up ${J(o?.r, 900)}; ${N.states(tag)}\napp\n${appLog(tag).filter((x) => /wsl/i.test(x)).slice(-15).join('\n')}`)
  verdict(`${t}: nothing starts the distro in 3 minutes`, gone === null ? null : woke === null && !starts.length, { gone, woke, starts: starts.length, secondTryLines: second(tag) }); await end()
}
async function freeze(tag, w, minimized) {
  const t = `D Orca frozen for 45 s${minimized ? ', minimized' : ''}`, { trace } = await begin(tag, w); if (minimized) log('minimized ' + J(await q.mainJs(`const w=require('electron').BrowserWindow.getAllWindows()[0];w.minimize();return w.isMinimized()`).catch(String)))
  const from = Date.now(), o = add(); let first = null; while (!first && Date.now() - from < 120000) { first = calls(trace, from).find((x) => x.start && /m="\$1"/.test(x.a)); await sleep(100) } if (!first) { verdict(`${t}: a reused shell was started`, null); return end() }
  await sleep(Math.max(0, 1000 - (Date.now() - first.t))); const kids = calls(trace, from).filter((x, _, a) => x.start && !a.some((y) => !y.start && y.pid === x.pid && y.began === x.t)).map((x) => x.pid), ids = [appPid(), ...kids]; log(`freeze ${iso(Date.now())} Orca and ${kids.length} wsl.exe`); const f = Date.now(), res = spawn('pwsh', ['-NoProfile', '-File', join(q.here, 'suspend.ps1'), '45', ids.join(',')], { windowsHide: true }); let out = ''; res.stdout.on('data', (d) => { out += d }); await new Promise((r) => res.on('exit', r)); log(out.trim())
  while (!o.end && Date.now() - f < 360000) await sleep(1000); log(`${t}: set-up ${o.end ? o.end - o.t : 'not over'} ms ${J(o.r, 1500)}\napp\n${appLog(tag).filter((x) => /wsl/i.test(x)).slice(-20).join('\n')}`); print('wsl.exe calls after the freeze', calls(trace, f + 44000), f); verdict(`${t}: the set-up succeeds`, /resumed/.test(out) ? ok(o) : null, { secondTryLines: second(tag), ms: o.end - o.t }); await end()
}
/** the Add dialog as the user fills it in; `go` is the click itself, `o.end` the moment it closes or shows an error */
async function addDialog(tag) {
  const DLG = `[...document.querySelectorAll('[data-slot=dialog-content][data-state=open]')].at(-1)`, press = (f) => q.click(q.rect(f)), button = (re, r) => press(`[...(${r}?.querySelectorAll('button')??[])].filter(b=>b.getClientRects().length&&!b.disabled).find(b=>${re}.test(b.innerText.trim()))`)
  await js(`g().openSettingsPage();g().openSettingsTarget({pane:'servers',repoId:null,sectionId:'wsl-hosts'});await zz(4000);return 1`); const at = [await button('/^Add WSL distro$/', 'document')]; await sleep(4000); at.push(await press(`document.querySelector('#add-wsl-distro')`)); await sleep(1500); at.push(await press(`[...document.querySelectorAll('[role=option]')].find(e=>/^${D}/.test(e.innerText.trim()))`)); await sleep(2000)
  log(`dialog ${J(at)} ${J(await js(`return ${DLG}?.innerText.replace(/\\n+/g,' | ')`), 900)}`); await q.shot(`${tag}-dialog`)
  return async () => { const o = { t: Date.now(), r: null }; o.click = await button('/^(Add|Add host|Start and add)$/', DLG); void (async () => { while (!o.end && Date.now() - o.t < 400000) { await sleep(500); const x = await js(`const d=${DLG};return {open:!!d,alert:d?.querySelector('[role=alert]')?.innerText??null}`).catch(() => null); if (x && (!x.open || x.alert)) { o.r = { ...x, st: await js(`return await window.api.runtimeEnvironments.wslHosts.getStatuses()`).catch(String) }; o.end = Date.now() } } })(); return o }
}
/** the user's Add while the key read waits, then the distro is stopped; `frozen`: that read's wsl.exe is suspended from just before the stop, so that it outlives it */
async function goneAdd(tag, w, frozen, stay) {
  const t = `Add by click, key read hangs, ${stay ? 'distro stays' : 'distro stopped'}${frozen ? ', its wsl.exe frozen' : ''}`, { trace } = await begin(tag, w), go = await addDialog(tag), v = watcher(0), o = await go(), waiting = () => { const l = lines(trace + '.exits'); return l.filter((x) => x.write && x.t >= o.t && !l.some((y) => y.answered && y.pid === x.pid && y.t >= x.t)).at(-1) }
  const t0 = Date.now(); while (!(v.stopped && waiting()) && Date.now() - t0 < 60000 && !o.end) await sleep(50); const h = waiting(); log(`watcher ${v.out.trim()} at ${v.stopped && iso(v.stopped)}; waiting command ${J(h, 700)}`)
  if (!v.stopped || !h) { v.kill(); verdict(`${t}: a command waits in a stopped shell`, null); return end() }
  const key = /e2ee-keypair/.test(h.write); log(`click ${o.click}`); if (stay) { while (!o.end && Date.now() - o.t < 300000) await sleep(300); v.kill(); await q.shot(`${tag}-add-ended`); print('wsl.exe calls from the hang on', calls(trace, h.t - 500), h.t); log(`the Add ended ${o.end - h.t} ms after the read was asked: ${J(o.r, 1500)}\n${appLog(tag).filter((x) => LINE.test(x)).join('\n')}`); verdict(`${t}: the second try answers and the Add succeeds`, key ? ok(o) && second(tag) > 0 : null, { key, secondTryLines: second(tag), ms: o.end - o.t }); return end() }
  let out = '', resumed = null; while (Date.now() - h.t < 4000) await sleep(50); v.kill()
  if (frozen) { const ids = (await family([h.pid])).map((p) => p.pid), f = spawn('pwsh', ['-NoProfile', '-File', join(q.here, 'suspend.ps1'), '45', ids.join(',')], { windowsHide: true }); f.stdout.on('data', (d) => { out += d; if (/resumed/.test(out)) resumed ??= Date.now() }); const x = Date.now(); while ((out.match(/suspended/g) ?? []).length < ids.length && Date.now() - x < 8000) await sleep(50); log(`frozen ${J(ids)} ${out.trim()}`) }
  while (Date.now() - h.t < 5000) await sleep(20); const e = Date.now(), said = quiet('wsl.exe', ['--terminate', D]).then((r) => log(`STOP ${iso(e)}, ${e - h.t} ms after the read was asked, took ${Date.now() - e} ms ${r}`)); let gone = null, woke = null, shot = false
  while (Date.now() - e < 185000) { const r = up(); if (!r) gone ??= Date.now() - e; if (r && gone !== null && woke === null) { woke = Date.now() - e; log(`RUNNING AGAIN after ${woke} ms`) } if (o.end && !shot) { shot = true; await sleep(1500); log(`the Add ended ${o.end - e} ms after the stop: ${J(o.r, 1500)}\nwindow ${J(await js(`return [...document.querySelectorAll('[data-sonner-toast],[role=dialog],[role=alert]')].map(x=>x.innerText)`).catch(String), 1200)}`); await q.shot(`${tag}-add-ended`) } await sleep(500) }
  await said; const died = lines(trace + '.exits').find((x) => 'code' in x && x.pid === h.pid && x.t >= h.t), starts = calls(trace, e + 1).filter((x) => x.start && !/--terminate/.test(x.a)); print('wsl.exe calls from the hang on', calls(trace, h.t - 500).filter((x) => x.start || 'code' in x), e); for (const x of starts.slice(0, 6)) log(`CALLER ${iso(x.t)}\n${x.s}`)
  log(`the waiting wsl.exe ${died ? `ended ${died.t - e} ms after the stop, code ${died.code} ${died.err}` : 'did not end'}${resumed ? `; resumed ${resumed - e} ms after the stop` : ''}\n${out.trim()}\napp\n${appLog(tag).filter((x) => /wsl/i.test(x)).slice(-15).join('\n')}`)
  verdict(`${t}: nothing starts the distro in 3 minutes`, gone === null || !key || (frozen && !(resumed - e >= 20000)) ? null : woke === null && !starts.length, { key, gone, woke, starts: starts.length, secondTryLines: second(tag), waitingEndedMs: died ? died.t - e : null }); verdict(`${t}: the Add ends with an answer`, key ? Boolean(o.end) && !ok(o) && Boolean(o.r?.alert) : null, { ms: o.end ? o.end - e : null, sentence: /stopped while Orca was setting it up\. Add it again to start it/.test(J(o.r, 5000)) }); await end()
}
const busy = Object.fromEntries([0, 1, 2, 3, 4, 5, 6, 8].flatMap((k) => [['k' + k, (t, w) => hang(t, w, 'busy' + k)], ['bc' + k, (t, w) => stopped(t, w, false, 'busy' + k)], ['ba' + k, (t, w) => stopped(t, w, true, 'busy' + k)]]))
const cases = { ...busy, gone: (t, w) => goneAdd(t, w, false), gonef: (t, w) => goneAdd(t, w, true), stay: (t, w) => goneAdd(t, w, false, true), a0: (t, w) => hang(t, w, 0), a05: (t, w) => hang(t, w, 0.5), a02: (t, w) => hang(t, w, 0.2), a1: (t, w) => hang(t, w, 1), a2: (t, w) => hang(t, w, 2), bauto: (t, w) => stopped(t, w, true), bclick: (t, w) => stopped(t, w, false), d: (t, w) => freeze(t, w, false), dmin: (t, w) => freeze(t, w, true) }
export async function run(...names) { app(); let i = 0; for (const n of names) { const id = `${++i}${Date.now().toString(36).slice(-4)}`; log(`##### ${n}`); try { await cases[n]('hr' + id, 'h' + id) } catch (e) { verdict(n, null, String(e.stack).slice(0, 900)); await q.shot('threw-' + n).catch(() => ''); await q.killApp().catch(() => '') } } }
