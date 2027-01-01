// LAB ONLY. node takeover.mjs <round> <main|copy|fix|same>:<terminals>[:nolook[:fit|closed]] ...  See "Output kept through a takeover" in RULE.md.
import { spawn } from 'node:child_process'
import * as fs from 'node:fs'
import { loadavg } from 'node:os'
import { join } from 'node:path'
import * as L from './lib.mjs'
import { watchApp, PAGE, correctAt } from './watch.mjs'
import { terminalLines } from './inside.mjs'
import { serviceState } from './service-state.mjs'
import {
  text,
  lines,
  wordOf,
  count,
  node,
  cmd,
  pick,
  clear,
  contents,
  make,
  send
} from './steps.mjs'
const { say, sleep, j, need, until, alive, WIN } = L,
  { OUT } = process.env
const [round, ...specs] = process.argv.slice(2)

export const mib = (pid) => {
  const v = WIN
    ? +L.sh('powershell.exe', [
        '-NoProfile',
        '-Command',
        `(Get-Process -Id ${pid}).PrivateMemorySize64`
      ]).stdout / 1048576
    : +L.sh('/bin/ps', ['-o', 'rss=', '-p', String(pid)]).stdout / 1024
  return Math.round(v * 10) / 10
}
const watchSteps = (name) => {
  const file = join(OUT, `${name}.json`),
    log = fs.openSync(join(OUT, `${name}-system.log`), 'w')
  const all = [
    spawn(process.execPath, [join(L.HERE, 'steps-watch.mjs'), file], { stdio: 'ignore' }),
    spawn(
      '/usr/bin/log',
      [
        'stream',
        '--style',
        'compact',
        '--predicate',
        'process IN {"syspolicyd", "XprotectService", "amfid", "trustd", "codesign"}'
      ],
      { stdio: ['ignore', log, 'ignore'] }
    )
  ]
  return () => all.forEach((p) => p.kill('SIGTERM'))
}
async function session(spec) {
  const [side, size, nolook, what] = spec.split(':'),
    fit = what === 'fit' || what === 'reopen',
    // 40,000 lines are 1.4 MB: the service keeps all of it, in main too.
    burst = fit ? 40000 : 90000,
    build = side === 'fix' ? 'fix' : 'main'
  // "<old>+<new>" names both sides of the takeover.
  const named = side.split('+'),
    pair = named.length === 2,
    // SIGNED: {"a": "1.4.330-adhoc.…"}; only releases run then, and launchd must run the service.
    signed = process.env.SIGNED && JSON.parse(process.env.SIGNED),
    // RELEASES: the same map for published builds on Linux and Windows, where nothing else changes.
    released = process.env.RELEASES && JSON.parse(process.env.RELEASES),
    version = (v) => signed?.[v] ?? released?.[v] ?? (v === 'v329' ? '1.4.329' : `1.4.327-lab.${v}`)
  const from = version(pair ? named[0] : build),
    to = pair ? version(named[1]) : side === 'same' ? from : `${from}2`
  const id = [round, side, size, nolook, what].filter(Boolean).join('-'),
    r = {
      id,
      round: +round,
      side,
      size: +size,
      look: !nolook,
      fit,
      closedOnly: what === 'closed',
      os: `${process.platform}-${process.arch}`
    }
  const o = new L.Orca(L.newProfile(id)),
    T = []
  let unwatch = () => {}
  const f = (t, x) => join(o.x, `${t.name}.${x}`)
  const service = (app) => {
    const d = o.daemons()
    need(d.length === 1 && d[0].app === app, `service ${j(d)}`)
    return d[0]
  }
  try {
    L.install(from)
    if (signed) {
      // The same steps without terminals, to compare with.
      unwatch = watchSteps(`steps-${id}-first`)
    }
    r.firstOpenAt = Date.now()
    await o.open()
    need(o.version === from, `version ${o.version}`)
    await sleep(3000)
    await clear(o)
    for (let i = 1; i <= r.size; i++) {
      T.push(await make(o, `t${i}`))
    }
    // Here the first service runs for certain.
    unwatch()
    for (const t of T) {
      await send(
        o,
        t,
        cmd(node, join(L.HERE, 'spill.cjs'), o.x, t.name, '-', burst, signed ? 'quiet' : '')
      )
    }
    await until('all started', () => T.every((t) => count(f(t, 'at'))), 90000, 500)
    // The one on screen is the newest, so it isn't first merely because it is the oldest.
    const V = T.at(-1)
    await pick(o, V.tabId)
    await sleep(8000)
    r.old = service(from)
    if (signed) {
      r.oldJob = L.launchdJob(r.old.pid)
      need(r.oldJob.label && r.old.kind === 'node', `old service is not launchd's ${j(r.oldJob)}`)
    }
    need(!(await o.quit()).forced, 'the app did not quit')
    const t0 = Date.now()
    fs.writeFileSync(join(o.x, 'go'), '')
    await until('all wrote', () => T.every((t) => count(f(t, 'at')) >= burst), 400000, 500)
    r.writeMs = Date.now() - t0
    await sleep(10000)
    r.closedBefore = mib(r.old.pid)
    if (r.closedOnly) {
      r.done = true
      return
    }
    // After the measurement, because looking collects garbage; before the second version starts, because its first read clears the flag.
    if (r.look) {
      r.held = await serviceState(r.old.pid)
    }
    if (to !== from) {
      L.install(to)
    }
    if (signed) {
      const since = Date.now()
      while (loadavg()[0] >= 1.5 && Date.now() - since < 180000) {
        await sleep(2000)
      }
      r.quiet = { load: loadavg(), waitedMs: Date.now() - since }
      say('QUIET', id, j(r.quiet))
      need(!process.env.TRIAL || r.size === 10 || r.quiet.load[0] < 1.5, 'the Mac stays busy')
      unwatch = watchSteps(`steps-${id}`)
    }
    o.page = null
    const logAt = o.log.length
    // The app's own milestones with times; the same in both builds.
    o.extraEnv = { ORCA_STARTUP_DIAGNOSTICS: '1' }
    o.onLaunch = async (app) => {
      await app.context().addInitScript(PAGE)
      await watchApp(app)
    }
    const opening = o.open()
    opening.catch(() => {})
    const drawn = until(
      'the first terminal is drawn',
      async () =>
        /P\d+#/.test(
          await o.page
            .locator(`.terminal-pane-root[data-terminal-tab-id="${V.tabId}"] .xterm-rows`)
            .first()
            .innerText({ timeout: 1000 })
        ),
      120000,
      30
    ).then(() => Date.now() - o.openedAt)
    r.drawnMs = await drawn
    // Only now, so that typing can't change the judged value.
    await o.page.evaluate(PAGE)
    const keyFrom = Date.now()
    r.focused = await o.page.evaluate(() =>
      Boolean(document.activeElement?.closest('.terminal-pane-root'))
    )
    let clicked = null
    await until(
      'typing is accepted',
      async () => {
        if (!clicked && Date.now() - keyFrom > 4000) {
          clicked = Date.now()
          await o.page
            .locator(`.terminal-pane-root[data-terminal-tab-id="${V.tabId}"] .xterm`)
            .first()
            .click()
        }
        await o.page.keyboard.press('q')
        return count(f(V, 'key'))
      },
      30000,
      40
    ).catch(() => {})
    r.clicked = clicked && clicked - o.openedAt
    // What the user feels while the hidden ones still restore: a key every 100 ms, from the press until the program has it.
    r.keys = []
    for (const until = Date.now() + 5000; Date.now() < until;) {
      const at = Date.now()
      await o.page.keyboard.press('k')
      r.keys.push([at])
      await sleep(Math.max(0, 100 - (Date.now() - at)))
    }
    // Whether older lines still come after the screen is right.
    r.buffer = []
    for (let i = 0; i < 6; i++) {
      r.buffer.push(await terminalLines(o.page).catch((e) => String(e).slice(0, 80)))
      await sleep(500)
    }
    await opening
    need(o.version === to, `version ${o.version}`)
    await sleep(1000)
    // Before the check, so a refused takeover is on record too.
    r.seenAfter = o.daemons().map((d) => ({ ...d, job: signed && L.launchdJob(d.pid) }))
    r.service = service(to)
    if (signed) {
      r.newJob = L.launchdJob(r.service.pid)
      need(
        r.newJob.label && r.service.kind === 'node',
        `new service is not launchd's ${j(r.newJob)}`
      )
    }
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
    unwatch()
    need(
      !/update_downloaded|quit_and_install_started/.test(o.log),
      'the app fetched an update by itself'
    )
    fs.writeFileSync(join(o.x, 'stop'), '')
    await until('all ended', () => T.every((t) => text(f(t, 'last'))), 60000, 500)
    await sleep(3000)
    r.lines = []
    for (const t of T) {
      const written = JSON.parse(text(f(t, 'last'))).n
      const readAt = Date.now()
      const got = (await contents(o, t.tabId)).lines.map((l) => l[0])
      const line = { name: t.name, written, ...lines(got, 'P', wordOf(t.name)) }
      if (process.env.DIAGNOSE) {
        const now = (await o.rpc('terminal.list', {})).terminals.find((x) => x.tabId === t.tabId)
        Object.assign(line, { readAt: readAt - o.openedAt, listed: now })
        if (line.unbroken < 4900) {
          // Late, or gone for good?
          await sleep(5000)
          line.again = lines(
            (await contents(o, t.tabId)).lines.map((l) => l[0]),
            'P',
            wordOf(t.name)
          )
        }
      }
      r.lines.push(line)
    }
    const { wrote } = JSON.parse(text(f(V, 'last'))),
      screen = await o.page.evaluate(() => globalThis.__screen ?? []),
      right = correctAt(screen, wrote)
    Object.assign(r.marks, {
      right: mark(right),
      typed: mark(+text(f(V, 'key')))
    })
    const seen = await o.app.evaluate(() => globalThis.__reopen)
    r.watched = mark(seen.installed)
    r.calls = seen.calls
      .filter((c) => process.env.DIAGNOSE || c.asked < o.openedAt + 60000)
      .map((c) => ({ ...c, asked: mark(c.asked), answered: mark(c.answered) }))
    // Unbroken lines a terminal still has from before the app asked for its first terminal; later ones reach every build alike.
    const asked = r.calls.find((c) => c.kind === 'createOrAttach')?.asked + o.openedAt
    for (const [i, t] of T.entries()) {
      const at = JSON.parse(text(f(t, 'last'))).wrote.findLast((w) => w[1] <= asked)?.[0]
      r.lines[i].before = at - (r.lines[i].last - r.lines[i].unbroken)
    }
    r.pane = seen.pane
      .filter((p) => process.env.DIAGNOSE || p.at < o.openedAt + 60000)
      .map((p) => ({ ...p, asked: mark(p.asked), at: mark(p.at) }))
    r.screen = screen.slice(0, 80).map((s) => [mark(s[0]), ...s.slice(1)])
    r.wrote = wrote.slice(0, 1)
    // From a line's writing to its showing, for the first 10 s of the open window.
    r.shownAfter = wrote
      .filter(([, at]) => at > o.openedAt + r.drawnMs && at < o.openedAt + r.drawnMs + 10000)
      .map(([n, at]) => [
        mark(at),
        (screen.find((s) => s[0] >= at && s[2] >= n)?.[0] ?? Number.NaN) - at
      ])
    const got = text(f(V, 'keyat'))
      .split('\n')
      .flatMap((l) => [...(l.split(' ')[1] ?? '')].map((c) => [c, +l.split(' ')[0]]))
      .filter(([c]) => c === 'k')
    r.keysLost = r.keys.length - got.length
    r.keys = r.keys.map(([at], i) => [mark(at), (got[i]?.[1] ?? Number.NaN) - at])
    r.blocks = seen.blocks
      .filter((b) => b[0] < o.openedAt + 60000)
      .map(([at, ms]) => [mark(at), ms])
    r.windowBlocks = (await o.page.evaluate(() => globalThis.__blocks ?? []))
      .filter((b) => b[0] < o.openedAt + 60000)
      .map(([at, ms]) => [mark(at), ms])
    r.shown = V.tabId
    r.startup = [...o.log.slice(logAt).matchAll(/^\[startup\] (\S+) t=(\d+)(.*)$/gm)].map((m) => [
      m[1],
      +m[2] + r.marks.app,
      m[3].trim().slice(0, 120)
    ])
    const listFrom = performance.now()
    fs.readdirSync(join(o.ud, 'daemon'))
    r.listMs = performance.now() - listFrom
    r.deadShells = T.filter((t) => !alive(t.pid)).length
    need(!(await o.quit()).forced, 'the app did not quit after')
    await sleep(20000)
    r.closedAfter = mib(service(to).pid)
    if (what === 'reopen') {
      // A restart, then an update: does either bring back what a pane lost, or make the loss permanent?
      r.reopened = []
      for (const next of [to, from]) {
        if (next !== to) {
          L.install(next)
        }
        o.page = null
        await o.open()
        need(o.version === next, `version ${o.version}`)
        await sleep(25000)
        const seenLines = []
        for (const t of T) {
          const got = (await contents(o, t.tabId)).lines.map((l) => l[0])
          seenLines.push({ name: t.name, ...lines(got, 'P', wordOf(t.name)) })
        }
        r.reopened.push({ version: next, lines: seenLines })
        need(!(await o.quit()).forced, 'the app did not quit after reopening')
        await sleep(5000)
      }
    }
    r.openedAt = o.openedAt
    r.done = true
  } catch (e) {
    r.stopped = String(e.stack ?? e).slice(0, 700)
    r.openedAt = o.openedAt
    await o.shot(id)
  } finally {
    unwatch()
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
  return r
}
if (process.argv[1] === import.meta.filename) {
  for (const s of specs) {
    const r = await session(s)
    // The next size is only for a Mac that stays busy.
    if (process.env.TRIAL && !r.stopped?.includes('stays busy')) {
      break
    }
  }
  process.exit(0)
}
