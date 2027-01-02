// LAB ONLY. node takeover.mjs same|cross. Released Orca, Node to Node: the new daemon kills itself at a fixed step of the takeover. What lives, what answers, and does a restart of the app bring it back?
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import { join } from 'node:path'
import * as L from './lib.mjs'
import { patch } from './takeover-points.mjs'
const { say, check, need, sleep, until, j, Orca, newProfile, APP } = L, OUT = 'C:\\wd3\\out', rows = [], mode = process.argv[2]
fs.mkdirSync(OUT, { recursive: true })
const keep = (v) => { rows.push(v); fs.writeFileSync(join(OUT, `takeover-${mode}-${process.env.ROUND}.json`), JSON.stringify(rows)); say('RESULT', j(v, 7000)) }
const copy = (name, change) => { const to = `C:\\wd3\\${name}`; spawnSync('robocopy', [APP, to, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/MT:8']); if (change) patch(join(to, 'resources/app.asar.unpacked/out/main/daemon-entry.js')); need(fs.existsSync(join(to, 'Orca.exe')), 'no copy'); return join(to, 'Orca.exe') }
const install = (setup) => { const r = L.install(setup); need(r.exit === 0, j(r)); say('installed', j(r)) }
let OLD
if (mode === 'cross') { install(process.env.SETUP_OLD); OLD = copy('old') }
install(process.env.SETUP_NEW); OLD ??= copy('old', true); const NEW = copy('new', true)
const daemons = (o, all) => all.filter((p) => /daemon-entry/.test(p.cmd ?? '') && (p.cmd ?? '').toLowerCase().includes(o.ud.toLowerCase())).map((p) => `${p.pid}:${p.born}`)
const said = (o) => o.log.split('\n').filter((l) => /\[daemon\]|terminal daemon|refus/i.test(l)).slice(-16).map((l) => l.slice(0, 230))
const MARKS = { 'cmd.exe': L.MARK['cmd.exe'], 'powershell.exe': L.MARK['powershell.exe'] }
/** One look at what the user has: which old shells answer, and why not. */
const look = async (o, ts) => {
  const r = { at: Date.now() - o.openedAt }
  const all = (await o.rpc('terminal.list', {}, 8000)).terminals; r.listed = all.length
  const n = Math.floor(Math.random() * 1e6), why = new Set()
  for (const sh of Object.keys(MARKS)) await Promise.all(all.map((x) => o.rpc('terminal.send', { terminal: x.handle, text: MARKS[sh](n), enter: true }, 8000).catch((e) => why.add(e.message.slice(0, 110)))))
  await sleep(1200); const text = (await Promise.all(all.map((x) => new L.Term(o, x.handle).text().catch(() => '')))).join('\n')
  r.answer = ts.filter((t) => text.includes(`M42${n}x${t.keep}`)).length; if (why.size) r.why = [...why]
  return r
}
const fresh = (o) => o.rpc('terminal.create', { worktree: `id:${o.wt}`, shell: 'cmd.exe' }, 20000).then(async ({ terminal }) => { const t = new L.Term(o, terminal.handle, 'cmd.exe'); return until('prompt', async () => /[A-Z]:\\[^>\n]*>/.test(await t.text()), 8000).then(() => 'yes', () => 'no prompt') }, (e) => e.message.slice(0, 160))
const shot = (o, name) => o.page?.screenshot({ path: join(OUT, name + '.png'), timeout: 8000 }).catch(() => {})
const points = process.env.DEFENDER === 'on' ? ['1 before the claim', '2 claimed', '4 resumed', '5 owner written'] : mode === 'cross' ? ['2 claimed', '4 resumed', '5 owner written'] : ['2 claimed', '3 adopted', '4 resumed', '5 owner written', '6 told to move in', '7 moved in']
const one = async (point, i) => {
  const o = new Orca(newProfile('node'), OLD), name = `${point ?? 'nothing'} ${i}`, file = `${mode}-${(point ?? 'nothing').split(' ')[0]}-${i}`
  await check(name, async () => {
    await o.open(); const ts = [await o.create('cmd.exe', 120000), await o.create('cmd.exe'), await o.create('powershell.exe', 120000)], d = o.daemon(), d0 = join(o.ud, 'daemon')
    const shells = o.family().filter((p) => /^(cmd|powershell|pwsh)\.exe$/i.test(p.name)); const live = (all) => shells.filter((s) => all.some((p) => p.pid === s.pid && p.born === s.born)).length
    await o.quit(); need(L.alive(d.pid), 'the daemon ended with the app'); fs.rmSync(join(d0, 'lab-points'), { force: true }); if (point) fs.writeFileSync(join(d0, 'lab-die'), point)
    o.exe = NEW; o.log = ''; const v = { name: point ?? 'nothing', i, mode, from: d.version, shells: shells.length, looks: [], t0: Date.now() }
    const state = () => { const all = L.procs(); return { shells: live(all), daemons: daemons(o, all).length, old: all.some((p) => p.pid === d.pid && /daemon-entry/.test(p.cmd ?? '')), hosts: o.hosts(all).length } }
    await o.open(); const end = Date.now() + (point ? (process.env.DEFENDER === 'on' && !/^5/.test(point) ? 110000 : 50000) : 6000)
    while (Date.now() < end) { const r = await look(o, ts).catch((e) => ({ at: Date.now() - o.openedAt, error: e.message.slice(0, 140) })); Object.assign(r, state()); if (v.looks.length % 3 === 1 || v.looks.length === 0) r.fresh = await fresh(o); v.looks.push(r); if (v.looks.length === 2) await shot(o, file + '-early'); await sleep(2500) }
    await shot(o, file + '-late'); v.died = fs.existsSync(join(d0, 'lab-died'))
    const ps = fs.existsSync(join(d0, 'lab-points')) ? fs.readFileSync(join(d0, 'lab-points'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []; v.steps = ps.map((p) => `${(p.at - ps[0].at).toFixed(1)} ${p.n}`); v.said = said(o)
    try { const f = fs.readdirSync(d0).concat(fs.existsSync(join(o.ud, 'logs')) ? fs.readdirSync(join(o.ud, 'logs')).map((x) => '../logs/' + x) : []).filter((x) => /daemon.*\.log$/.test(x)); v.daemonLog = f.flatMap((x) => fs.readFileSync(join(d0, x), 'utf8').split('\n')).filter((l) => /handover|shutdown|orphan|exit/.test(l)).slice(-14).map((l) => l.slice(0, 220)) } catch (e) { v.daemonLog = e.message }
    if (point) {
      await o.quit(); o.log = ''; v.closed = state(); await o.open(); await sleep(5000); v.restart = { ...(await look(o, ts).catch((e) => ({ error: e.message.slice(0, 140) }))), ...state(), fresh: await fresh(o), said: said(o).slice(-6) }; await shot(o, file + '-restart')
      const left = (process.env.DEFENDER === 'on' ? 175000 : 100000) - (Date.now() - v.t0); if (v.restart.shells && left > 0) await sleep(left); v.end = { after: Date.now() - v.t0, ...state() }
    }
    keep(v); need(!point || v.died, 'the new daemon did not die at that step'); need(point || v.steps.some((s) => /old: retires|claimed/.test(s)), 'no takeover happened'); return v.steps
  })
  if (o.main && L.alive(o.main)) await o.quit().catch(() => {}); await o.stopDaemons().catch((e) => say(e.message)); o.destroy(); await sleep(1000)
}
await check('ran to its end', async () => { for (let i = 0; i < 3; i++) { await one(null, i); if (!rows.at(-1)?.steps.length) throw new Error('stopped: no takeover without a fault'); for (const p of points) await one(p, i) } })
say(`RESULT good=${L.tally.good} bad=${L.tally.bad}`); process.exit(L.tally.bad ? 1 : 0)
