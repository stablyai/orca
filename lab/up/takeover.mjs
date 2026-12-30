// LAB ONLY. node takeover.mjs <round> <main|fix|same>:<terminals> ...  See "Output kept through a takeover" in RULE.md.
import * as fs from 'node:fs'
import { join } from 'node:path'
import * as L from './lib.mjs'
import { text, lines, count, node, cmd, pick, clear, contents, make, send } from './steps.mjs'
const { say, sleep, j, need, until, alive, WIN } = L,
  { OUT } = process.env
const [round, ...specs] = process.argv.slice(2)

/** In the app: what the service itself says about each terminal's output, straight from its replies. */
export const watchTakes = (app) =>
  app.evaluate(({ BrowserWindow }) => {
    // The service clears a flag at the first full read: a terminal without a true one was read before this was in place.
    const seen = {
      installed: Math.round(performance.now()),
      windows: BrowserWindow.getAllWindows().length,
      asked: 0,
      ungreeted: 0
    }
    const takes = [],
      greeted = new WeakSet()
    globalThis.__takes = () => ({ takes, watch: { ...seen, unanswered: asked.size } })
    const asked = new Map(),
      parts = new WeakMap()
    const { Socket } = process.getBuiltinModule('node:net')
    const { push, write } = Socket.prototype
    Socket.prototype.write = function (data, ...rest) {
      if (data?.includes?.('"type":"hello"')) {
        greeted.add(this)
      }
      if (data?.includes?.('"takePendingOutput"')) {
        for (const l of data.toString().split('\n').filter(Boolean)) {
          try {
            const m = JSON.parse(l)
            if (m.type === 'takePendingOutput') {
              seen.asked++
              seen.firstAsk ??= Math.round(performance.now())
              seen.ungreeted += greeted.has(this) ? 0 : 1
              asked.set(m.id, [m.payload.sessionId, m.payload.includeSnapshot === true])
            }
          } catch {}
        }
      }
      return write.call(this, data, ...rest)
    }
    Socket.prototype.push = function (chunk, enc) {
      if (chunk && asked.size) {
        const had = parts.get(this) ?? []
        had.push(chunk.toString('latin1'))
        if (had.at(-1).includes('\n')) {
          const all = had.join('').split('\n')
          parts.set(this, [all.pop()])
          for (const l of all) {
            const id = /"id":"([^"]+)"/.exec(l.slice(0, 300))?.[1] ?? /"id":"([^"]+)"/.exec(l)?.[1]
            if (asked.has(id)) {
              const [session, full] = asked.get(id)
              asked.delete(id)
              takes.push({
                ms: Math.round(performance.now()),
                session,
                full,
                overflowed: /"overflowed":(true|false)/.exec(l)?.[1] ?? null,
                tail: l.includes('"overflowTail":{'),
                chars: l.length
              })
            }
          }
        } else {
          parts.set(this, had)
        }
      }
      return push.call(this, chunk, enc)
    }
    return true
  })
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
  const [side, size] = spec.split(':'),
    build = side === 'fix' ? 'fix' : 'main'
  const from = `1.4.327-lab.${build}`,
    to = side === 'same' ? from : `${from}2`
  const id = `${round}-${side}-${size}`,
    r = { id, round: +round, side, size: +size, os: `${process.platform}-${process.arch}` }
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
    if (to !== from) {
      L.install(to)
    }
    o.page = null
    o.onLaunch = watchTakes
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
    // A read can be under way at this moment.
    await until(
      'every read is answered',
      async () => {
        Object.assign(r, await o.app.evaluate(() => globalThis.__takes()))
        return r.watch.unanswered === 0
      },
      20000
    )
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
  const flagged = new Set(
    (r.takes ?? []).filter((t) => t.overflowed === 'true').map((t) => t.session)
  )
  say(
    'SESSION',
    id,
    r.done ? 'done' : r.stopped,
    j({
      drawn: r.drawnMs,
      moved: r.moved,
      overflowed: flagged.size,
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
