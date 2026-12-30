// LAB ONLY. node memory.mjs <round> <main|fix>:<takeover|none>:<loss|fit> ...: who holds how much memory while the app is open again. "Memory of the open app" in RULE.md.
import * as fs from 'node:fs'
import { join } from 'node:path'
import * as L from './lib.mjs'
import { serviceState } from './service-state.mjs'
import { mib } from './takeover.mjs'
import { text, count, node, cmd, pick, clear, make, send } from './steps.mjs'
const { say, sleep, j, need, until } = L,
  { OUT } = process.env,
  SIZE = 20
const [round, ...specs] = process.argv.slice(2)
const med = (a) => a.toSorted((x, y) => x - y)[a.length >> 1]
for (const spec of specs) {
  const [side, how, kind] = spec.split(':'),
    id = `mem-${round}-${side}-${how}-${kind}`,
    burst = kind === 'fit' ? 40000 : 90000
  const r = { id, round: +round, side, how, kind, os: `${process.platform}-${process.arch}` }
  const o = new L.Orca(L.newProfile(id)),
    T = [],
    f = (t, x) => join(o.x, `${t.name}.${x}`)
  const service = () => {
    const d = o.daemons()
    need(d.length === 1, `services ${j(d)}`)
    return d[0]
  }
  const app = async () =>
    Object.fromEntries(
      Object.entries(
        Object.groupBy(
          await o.app.evaluate(({ app: a }) =>
            a.getAppMetrics().map((m) => [m.type, m.memory.workingSetSize / 1024])
          ),
          ([type]) => type
        )
      ).map(([type, l]) => [type, Math.round(l.reduce((n, [, v]) => n + v, 0))])
    )
  const look = async (pid) => {
    const s = await serviceState(pid)
    return {
      after: mib(pid),
      memory: Object.fromEntries(
        Object.entries(s.memory).map(([k, v]) => [k, Math.round((v / 1048576) * 10) / 10])
      ),
      heldMiB:
        Math.round(
          (s.reduce((n, x) => n + (x.older?.chars ?? 0) + (x.newest?.chars ?? 0), 0) / 1048576) *
            100
        ) / 100,
      bases: s.reduce((n, x) => n + (x.older?.base ? 1 : 0) + (x.newest?.base ? 1 : 0), 0),
      terminals: s.length
    }
  }
  try {
    const from = `1.4.327-lab.${side}`
    L.install(from)
    await o.open()
    await sleep(3000)
    await clear(o)
    for (let i = 1; i <= SIZE; i++) {
      T.push(await make(o, `t${i}`))
    }
    for (const t of T) {
      await send(o, t, cmd(node, join(L.HERE, 'spill.cjs'), o.x, t.name, '-', burst))
    }
    await until('all started', () => T.every((t) => count(f(t, 'at'))), 90000, 500)
    await pick(o, T.at(-1).tabId)
    await sleep(8000)
    r.openBefore = mib(service().pid)
    need(!(await o.quit()).forced, 'the app did not quit')
    fs.writeFileSync(join(o.x, 'go'), '')
    await until('all wrote', () => T.every((t) => count(f(t, 'at')) >= burst), 400000, 500)
    await sleep(10000)
    const old = service()
    r.closedBefore = mib(old.pid)
    if (how === 'takeover') {
      L.install(`${from}2`)
    }
    o.page = null
    // Once a second from the new service's start, or its peak while the terminals restore would be missed.
    r.open = []
    let opened = false
    const opening = o.open().finally(() => (opened = true))
    opening.catch(() => {})
    const sample = (pid) =>
      r.open.push([Math.round((Date.now() - o.openedAt) / 100) / 10, mib(pid)])
    while (!opened) {
      let d = []
      try {
        d = o.daemons()
      } catch {}
      if (d.length === 1 && d[0].pid && (how === 'none' || d[0].pid !== old.pid)) {
        sample(d[0].pid)
      }
      await sleep(1000)
    }
    await opening
    // The app can answer before the old service has gone.
    if (how === 'takeover') {
      await until(
        'the takeover',
        () => {
          const d = o.daemons()
          return d.length === 1 && d[0].pid && d[0].pid !== old.pid
        },
        60000,
        200
      )
    }
    const now = service()
    need((now.pid !== old.pid) === (how === 'takeover'), 'takeover or none')
    while (Date.now() - o.openedAt < 200000) {
      sample(now.pid)
      await sleep(Date.now() - o.openedAt < 60000 ? 1000 : 10000)
    }
    const last = r.open.filter(([at]) => at > 150).map((x) => x[1])
    r.settled = med(last)
    const peak = r.open.reduce((a, b) => (b[1] > a[1] ? b : a))
    // How long it stays more than 10 MiB above where it settles.
    r.peak = {
      mib: peak[1],
      at: peak[0],
      until: r.open.findLast((x) => x[1] > r.settled + 10)?.[0] ?? null
    }
    r.app = await app()
    r.openLook = await look(now.pid)
    await sleep(20000)
    r.openLater = mib(now.pid)
    need(!(await o.quit()).forced, 'the app did not quit after')
    await sleep(20000)
    r.closedAfter = mib(now.pid)
    r.closedLook = await look(now.pid)
    const listFrom = performance.now()
    fs.readdirSync(join(o.ud, 'daemon'))
    r.listMs = performance.now() - listFrom
    r.done = true
  } catch (e) {
    r.stopped = String(e.stack ?? e).slice(0, 700)
    await o.shot(id)
  } finally {
    fs.writeFileSync(join(OUT, `${id}-app.log`), o.log.slice(-2e6))
    o.destroy()
    for (const t of T) {
      L.kill(+text(f(t, 'spillpid')))
      L.kill(t.pid)
    }
    fs.writeFileSync(join(OUT, `${id}.json`), JSON.stringify(r, null, 1))
    await sleep(2000)
  }
  say('MEMORY', id, r.done ? 'done' : r.stopped, j({ ...r, open: r.open?.length }, 2000))
}
process.exit(0)
