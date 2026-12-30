// LAB ONLY. node takeover.mjs <round> <main|fix|same>:<terminals>[:nolook] ...  See "Output kept through a takeover" in RULE.md.
import * as fs from 'node:fs'
import { join } from 'node:path'
import * as L from './lib.mjs'
import { serviceState } from './service-state.mjs'
import { text, lines, count, node, cmd, pick, clear, contents, make, send } from './steps.mjs'
const { say, sleep, j, need, until, alive, WIN } = L,
  { OUT } = process.env
const [round, ...specs] = process.argv.slice(2)

const mib = (pid) => {
  const v = WIN
    ? +L.sh('powershell.exe', [
        '-NoProfile',
        '-Command',
        `(Get-Process -Id ${pid}).PrivateMemorySize64`
      ]).stdout / 1048576
    : +L.sh('/bin/ps', ['-o', 'rss=', '-p', String(pid)]).stdout / 1024
  return Math.round(v * 10) / 10
}
async function session(spec) {
  const [side, size, nolook] = spec.split(':'),
    build = side === 'fix' ? 'fix' : 'main'
  const from = `1.4.327-lab.${build}`,
    to = side === 'same' ? from : `${from}2`
  const id = [round, side, size, nolook].filter(Boolean).join('-'),
    r = {
      id,
      round: +round,
      side,
      size: +size,
      look: !nolook,
      os: `${process.platform}-${process.arch}`
    }
  const o = new L.Orca(L.newProfile(id)),
    T = []
  const f = (t, x) => join(o.x, `${t.name}.${x}`)
  const service = (app) => {
    const d = o.daemons()
    need(d.length === 1 && d[0].app === app, `service ${j(d)}`)
    return d[0]
  }
  try {
    L.install(from)
    await o.open()
    need(o.version === from, `version ${o.version}`)
    await sleep(3000)
    await clear(o)
    for (let i = 1; i <= r.size; i++) {
      T.push(await make(o, `t${i}`))
    }
    for (const t of T) {
      await send(o, t, cmd(node, join(L.HERE, 'spill.cjs'), o.x, t.name))
    }
    await until('all started', () => T.every((t) => count(f(t, 'at'))), 90000, 500)
    await pick(o, T[0].tabId)
    await sleep(8000)
    r.old = service(from)
    need(!(await o.quit()).forced, 'the app did not quit')
    const t0 = Date.now()
    fs.writeFileSync(join(o.x, 'go'), '')
    await until('all wrote', () => T.every((t) => count(f(t, 'at')) >= 90000), 400000, 500)
    r.writeMs = Date.now() - t0
    await sleep(10000)
    r.closedBefore = mib(r.old.pid)
    // After the measurement, because looking collects garbage; before the second version starts, because its first read clears the flag.
    if (r.look) {
      r.held = await serviceState(r.old.pid)
    }
    if (to !== from) {
      L.install(to)
    }
    o.page = null
    const logAt = o.log.length
    const opening = o.open()
    opening.catch(() => {})
    const drawn = until(
      'the first terminal is drawn',
      async () =>
        /P\d+#/.test(
          await o.page
            .locator(`.terminal-pane-root[data-terminal-tab-id="${T[0].tabId}"] .xterm-rows`)
            .first()
            .innerText({ timeout: 1000 })
        ),
      120000,
      30
    ).then(() => Date.now() - o.openedAt)
    r.drawnMs = await drawn
    await opening
    need(o.version === to, `version ${o.version}`)
    await sleep(1000)
    r.service = service(to)
    r.openAfterTakeover = mib(r.service.pid)
    // Marks in ms after the start of the app; the takeover runs from the new service's start to the app's line that it is complete.
    const mark = (at) => (at ? Math.round(at - o.openedAt) : null)
    r.marks = {
      app: mark(await o.app.evaluate(() => performance.timeOrigin)),
      window: mark(o.windowAt),
      service: side === 'same' ? null : mark(r.service.startedAt),
      moved: mark(o.movedAt)
    }
    r.moved = /Live handover completed \((\d+) session/.exec(o.log.slice(logAt))?.[1] ?? null
    if (side !== 'same') {
      need(r.service.pid !== r.old.pid && !alive(r.old.pid), 'the old service was kept')
    }
    await sleep(25000)
    fs.writeFileSync(join(o.x, 'stop'), '')
    await until('all ended', () => T.every((t) => text(f(t, 'last'))), 60000, 500)
    await sleep(3000)
    r.lines = []
    for (const t of T) {
      const written = JSON.parse(text(f(t, 'last'))).n
      const got = (await contents(o, t.tabId)).lines.map((l) => l[0])
      r.lines.push({ name: t.name, written, ...lines(got, 'P') })
    }
    r.deadShells = T.filter((t) => !alive(t.pid)).length
    need(!(await o.quit()).forced, 'the app did not quit after')
    await sleep(20000)
    r.closedAfter = mib(service(to).pid)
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
  say(
    'SESSION',
    id,
    r.done ? 'done' : r.stopped,
    j({
      drawn: r.drawnMs,
      moved: r.moved,
      overflowed: r.held?.filter((h) => h.overflowed).length,
      kept: r.lines && [
        Math.min(...r.lines.map((l) => l.kept)),
        Math.max(...r.lines.map((l) => l.kept))
      ],
      bad: r.lines?.filter((l) => l.missing || l.repeated || l.backward || l.last !== l.written)
        .length,
      mib: [r.closedBefore, r.openAfterTakeover, r.closedAfter]
    })
  )
}
if (process.argv[1] === import.meta.filename) {
  for (const s of specs) {
    await session(s)
  }
  process.exit(0)
}
