/* RULE.md: one session of one side on one profile. env: SIDE PROFILE OUT [TRIAL] */
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createChatBurst } from '../../config/scripts/performance/fleet-gate/fleet-gate-launch-burst.mjs'
import * as l from './lib.mjs'
const { must, sleep, sh, until, LAB, UD, REPOS, STUB, ROOT } = l
const { SIDE, PROFILE, OUT } = process.env, TRIAL = !!process.env.TRIAL
const REST = TRIAL ? 60e3 : 390e3, AFTER = TRIAL ? 90e3 : 600e3, ROUNDS = 12, ROUND = 15e3, STREAM = 300e3
const res = { side: SIDE, profile: PROFILE, steps: {} }, t0 = Date.now()
const save = () => fs.writeFileSync(`${OUT}/results.json`, JSON.stringify(res, null, 1))
const step = async (name, f) => { const n = {}; const r = (res.steps[name] = { ok: false, n }); try { await f(n); r.ok = true } catch (e) { r.error = String(e.message).slice(0, 700) } console.log(((Date.now() - t0) / 1000).toFixed(0), r.ok ? 'PASS' : 'FAIL', name, JSON.stringify(n).slice(0, 1200), r.error ?? ''); save(); if (!r.ok) await o?.page.screenshot({ path: `${OUT}/${name.replaceAll(' ', '-')}.png` }).catch(() => {}); return r.ok }
let o
const MB = (k) => Math.round(k / 102.4) / 10
const backendPid = () => o.app.evaluate(({ app }) => app.getAppMetrics().find((m) => m.type === 'Utility' && (m.serviceName === 'Orca backend' || m.name === 'Orca backend'))?.pid ?? 0)
const kind = (p, be) => /daemon-entry/.test(p.cmd) ? 'daemon' : /orca-terminal-host/.test(p.exe) ? 'host' : /orca-sidecar/.test(p.exe) ? 'watcher'
  : /orca-runtime/.test(p.exe) ? (/-core$/.test(p.exe) && /internal-child backend-entry/.test(p.cmd) ? 'core' : `helper ${/internal-child (\S+)/.exec(p.cmd)?.[1] ?? '?'}`)
  : p.pid === o.child.pid ? 'main' : p.pid === be ? 'core' : /--type=renderer/.test(p.cmd) ? 'window' : /--type=/.test(p.cmd) ? 'other electron' : 'electron child'
// Shared pages once: the sum of each process's fair share. ram = own + file; swap apart.
const read = async () => {
  const be = await backendPid(), all = JSON.parse(spawnSync('sudo', ['python3', '-I', `${import.meta.dirname}/smaps.py`, `${ROOT}/`], { encoding: 'utf8', maxBuffer: 1 << 28 }).stdout)
  const orca = all.filter((p) => p.exe.startsWith(`${ROOT}/`)), by = {}, tot = { total: 0, own: 0, file: 0, swap: 0, n: orca.length }
  for (const p of orca) { const k = kind(p, be), b = (by[k] ??= { n: 0, total: 0, own: 0, file: 0 }); b.n++; for (const s of ['own', 'program', 'files']) { const v = p[s], f = s === 'own' ? 0 : v.Pss - v.Pss_Dirty; for (const q of [b, tot]) { q.total += v.Pss + v.SwapPss; q.file += f; q.own += v.Pss + v.SwapPss - f } tot.swap += v.SwapPss } }
  const core = orca.find((p) => kind(p, be) === 'core')
  if (core && l.coreOf(SIDE)) tot.coreMaps = core.maps
  for (const q of [tot, ...Object.values(by)]) for (const k of ['total', 'own', 'file', 'swap']) if (k in q) q[k] = MB(q[k])
  return { ...tot, by }
}
const checkSide = (m) => { try { strictSide(m) } catch (e) { if (!TRIAL) throw e; console.log('CHECK', (res.check = e.message)) } }
const strictSide = (m) => {
  must(m.by.daemon?.n === 1, `daemon: ${JSON.stringify(Object.keys(m.by))}`)
  const d = sh(`readlink /proc/$(pgrep -f [d]aemon-entry | head -1)/exe`); must(/electron$/.test(d), `daemon is ${d}`)
  must(SIDE.startsWith('main') ? !m.by.core : m.by.core?.n === 1, `core process: ${JSON.stringify(m.by.core)}`)
  if (!SIDE.startsWith('main')) { const c = sh('pgrep -fa "[o]rca-runtime-core --orca-internal-child backend-entry" || true'); must((c.includes(l.coreOf(SIDE) ?? 'none')) === Boolean(l.coreOf(SIDE)) && (l.coreOf(SIDE) ? true : !c), `core program: ${c || 'electron'}`) }
}
// Which parts of the program file the core has mapped.
const sections = (label) => { if (!l.coreOf(SIDE)) return; const r = spawnSync('bash', ['-c', `sudo python3 -I '${import.meta.dirname}/pages.py' $(pgrep -f '^${l.coreOf(SIDE)} --orca-internal-child backend-entry' | head -1) '${l.coreOf(SIDE)}'`], { encoding: 'utf8', maxBuffer: 1 << 28 }); fs.writeFileSync(`${OUT}/sections-${label}.txt`, r.stdout + r.stderr) }
// CPU of every Orca process, kept after one ends.
const ticks = new Map()
const cpuScan = () => { for (const p of fs.readdirSync('/proc')) if (/^\d+$/.test(p)) try { if (!fs.readlinkSync(`/proc/${p}/exe`).startsWith(`${ROOT}/`)) continue; const s = fs.readFileSync(`/proc/${p}/stat`, 'utf8'), f = s.slice(s.lastIndexOf(')') + 2).split(' '); ticks.set(`${p}:${f[19]}`, +f[11] + +f[12]) } catch {} return new Map(ticks) }
const cpu = (a, b) => { let s = 0; for (const [k, v] of b) s += v - (a.get(k) ?? 0); return s / 100 }
const probe = {
  start: () => o.app.evaluate(() => { const { monitorEventLoopDelay } = process.getBuiltinModule('node:perf_hooks'); const s = (globalThis.__lab ??= { h: monitorEventLoopDelay({ resolution: 10 }) }); clearInterval(s.t); s.h.enable(); s.h.reset(); s.max = 0; s.over = 0; let at = performance.now(); s.t = setInterval(() => { const n = performance.now(), d = n - at - 10; at = n; if (d > s.max) s.max = d; if (d > 50) s.over++ }, 10) }),
  read: () => o.app.evaluate(() => ({ maxMs: Math.round(Math.max(globalThis.__lab.max, globalThis.__lab.h.max / 1e6)), over50: globalThis.__lab.over })),
  // Round trips from the window to the core, where the work is when it is not in main.
  ping: () => o.page.evaluate(() => { const s = (window.__ping = { ms: [], failed: 0 }); const go = async () => { const t = performance.now(); try { const r = await window.api.runtime.call({ method: 'worktree.list', params: { limit: 5 } }); if (!r.ok) s.failed++ } catch { s.failed++ } s.ms.push(performance.now() - t); s.t = setTimeout(go, 200) }; go() }),
  pong: () => o.page.evaluate(() => { clearTimeout(window.__ping.t); const m = window.__ping.ms.sort((a, b) => a - b); return { n: m.length, failed: window.__ping.failed, p50: Math.round(m[m.length >> 1] * 10) / 10, p95: Math.round(m[Math.floor(m.length * 0.95)] * 10) / 10, maxMs: Math.round(m.at(-1)) } })
}
const key = async () => {
  const w = o.page.evaluate(() => new Promise((done) => { const rows = [...document.querySelectorAll('.xterm-rows')].find((r) => r.checkVisibility() && r.offsetParent); if (!rows) return done(-2); let t = 0; const k = () => (t = performance.now()), end = (v) => { m.disconnect(); removeEventListener('keydown', k, true); done(v) }, m = new MutationObserver(() => t && end(performance.now() - t)); addEventListener('keydown', k, true); m.observe(rows, { childList: true, subtree: true, characterData: true }); setTimeout(() => end(-1), 5000) }))
  await sleep(25); await o.page.keyboard.press('x'); const v = Math.round((await w) * 10) / 10; await sleep(60); return v
}
fs.rmSync(`${LAB}/cur`, { recursive: true, force: true }); sh(`cp -a ${LAB}/seed-${PROFILE} ${LAB}/cur; git -C ${REPOS}/wt-0001 status --short | wc -l; cat ${ROOT}/out/main/*.js ${ROOT}/out/shipped/* ${ROOT}/out/desktop-bun-aot-core*/* ${ROOT}/node_modules/electron/dist/* >/dev/null 2>&1 || true`)
let home, all
const around = /-one$/.test(SIDE) ? 4096 : 65536
const go = await step('start', async (n) => {
  n.around = +sh(`sudo bash -c 'mountpoint -q /sys/kernel/debug || mount -t debugfs none /sys/kernel/debug; echo ${around} > /sys/kernel/debug/fault_around_bytes; cat /sys/kernel/debug/fault_around_bytes'`); must(n.around === around, `fault around ${n.around}`)
  o = await l.launch(SIDE, `${OUT}/app.log`); n.windowMs = o.windowMs; n.coreMs = o.coreMs
  await until('a prompt', async () => /\$/.test(await l.text(o.page)), 60000, 20); n.usableMs = Date.now() - o.at
  n.owner = (await o.page.evaluate(() => window.api.app.desktopCoreOwner.getStatus())).appliedOwner; must(n.owner === l.sideEnv(SIDE).ORCA_DESKTOP_CORE_OWNER, `owner ${n.owner}`)
  n.visible = await o.page.evaluate(() => document.visibilityState); must(n.visible === 'visible', 'the window is hidden'); n.dialog = await l.dialogs(o.page); all = await l.worktrees(o.page); home = all.at(-1); n.projects = all.length; must(n.projects === (PROFILE === 'new' ? 1 : 20), `projects ${n.projects}`)
})
if (go && (await step('rest', async (n) => { await sleep(REST); Object.assign(n, await read()); checkSide(n); sections('rest') }))) {
  await step('work', async (n) => {
    if (PROFILE === 'new') for (let i = 2; i <= 6; i++) await l.addRepo(o.page, i)
    all = await l.worktrees(o.page); const busy = all.filter((w) => w.id !== home.id).slice(0, 5); must(busy.length === 5, 'five busy projects')
    fs.writeFileSync(`${LAB}/cur/terminal-streamer.cjs`, `const end=Date.now()+${STREAM};let i=0;const t=setInterval(()=>{if(Date.now()>end){clearInterval(t);console.log('finished');return}let s='\\x1b]0;agent step '+i+'\\x07';for(let k=0;k<20;k++)s+='\\x1b[3'+(k%7+1)+'m['+(++i)+']\\x1b[0m compiling module part '+i+' of the project, still going\\r\\n';process.stdout.write(s)},200)`)
    n.terminals = 0
    for (const w of [...busy, ...busy]) { const r = await l.rpc(o.page, 'terminal.create', { worktree: `id:${w.id}`, clientMutationId: crypto.randomUUID(), command: `'${process.execPath}' '${LAB}/cur/terminal-streamer.cjs'`, presentation: 'background' }); must(r.terminal?.handle, 'terminal'); n.terminals++ }
    const offset = all.findIndex((w) => w.id === busy[0].id), chats = await createChatBurst(o.page, 5, offset, 'commands: 10\nplease work on this, stream-load')
    n.chats = chats.sessionIds.length; must(n.chats === 5, `chats refused ${JSON.stringify(chats.refused)}`)
    const began = Date.now(); await sleep(8000); n.agents = +sh(`pgrep -fc '${STUB}/stub.cjs' || true`); must(n.agents >= 5, `stand-in agents running: ${n.agents}`)
    await probe.start(); await probe.ping(); const a = cpuScan(), w0 = Date.now(), scan = setInterval(cpuScan, 3000); let edits = 0
    const edit = setInterval(() => { edits++; for (const w of busy) fs.appendFileSync(`${w.path}/src/area-1/file-31.ts`, `export const live${edits} = ${edits}\n`) }, 3000)
    n.keys = []
    try { for (let r = 0; r < ROUNDS; r++) { const end = w0 + (r + 1) * ROUND; await l.show(o.page, busy[r % 5].id); await sleep(5000); await l.show(o.page, home.id); await sleep(1500); await o.page.locator('.xterm-helper-textarea:visible').first().focus().catch(() => {}); for (let k = 0; k < 10; k++) n.keys.push(await key()); await o.page.keyboard.press('Control+u'); await sleep(Math.max(0, end - Date.now())) } } finally { clearInterval(scan) }
    n.cpuS = Math.round(cpu(a, cpuScan()) * 10) / 10; n.windowS = Math.round((Date.now() - w0) / 100) / 10; n.main = await probe.read(); n.core = await probe.pong(); n.edits = edits
    n.reads = []; for (let i = 0; i < 4; i++) { n.reads.push(await read()); await sleep(12000) } clearInterval(edit)
    checkSide(n.reads.at(-1)); n.stillWorkingS = Math.round((began + STREAM - Date.now()) / 1000); must(n.stillWorkingS > 0, 'work ended before the last reading')
    for (const k of ['total', 'own', 'file', 'swap']) n[k] = Math.round((n.reads.reduce((s, r) => s + r[k], 0) / 4) * 10) / 10
    n.by = n.reads.at(-1).by; n.undrawn = n.keys.filter((k) => k < 0).length
    await until('work finished', () => Date.now() > began + STREAM + 5000, STREAM, 500)
  })
  await step('rest after work', async (n) => { await sleep(AFTER); Object.assign(n, await read()); checkSide(n); sections('after'); n.agents = +sh(`pgrep -fc '${STUB}/stub.cjs' || true`) })
}
await o?.page.screenshot({ path: `${OUT}/end.png` }).catch(() => {})
await step('quit', async (n) => { const t = Date.now(); await o.close(); n.ms = Date.now() - t })
res.errors = {}; for (const e of o?.errors ?? []) { const k = e.replace(/\d{2,}|[0-9a-f]{8}-[0-9a-f-]{27}/g, '#').slice(0, 200); res.errors[k] = (res.errors[k] ?? 0) + 1 }
save(); console.log('errors', JSON.stringify(res.errors, null, 1)); sh(`cp -r ${UD}/logs ${OUT}/applogs 2>/dev/null; for r in ${REPOS}/*; do git -C $r checkout -q -- src/area-1/file-31.ts; done; rm -f ${STUB}/*.jsonl`)
process.exit(0)
