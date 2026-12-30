// LAB ONLY. node order.mjs <main|fix> <row>...: what could go wrong while hidden terminals still restore after a takeover. "Rows" in RULE.md.
import * as fs from 'node:fs'
import { join } from 'node:path'
import * as L from './lib.mjs'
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
  handle,
  send
} from './steps.mjs'
const { say, sleep, j, need, until, alive } = L,
  { OUT } = process.env
const [side, ...rows] = process.argv.slice(2),
  SIZE = 20
const VERSION = [`1.4.327-lab.${side}`, `1.4.327-lab.${side}2`]
const TITLES = {
  t5: '✳ Claude Code',
  t6: '⠐ Claude Code',
  t12: '✳ Claude Code',
  t13: '⠐ Claude Code'
}
const TYPED = Array.from({ length: 40 }, (_, i) => `k${i}.`).join('')
async function row(name) {
  const o = new L.Orca(L.newProfile(`order-${side}-${name}`)),
    T = [],
    r = { name, side, os: `${process.platform}-${process.arch}`, wrong: [] }
  const f = (t, x) => join(o.x, `${t.name}.${x}`),
    wrong = (ok, what) => ok || r.wrong.push(what)
  const screen = (t) =>
    o.page
      .locator(`.terminal-pane-root[data-terminal-tab-id="${t.tabId}"] .xterm-rows`)
      .first()
      .innerText({ timeout: 1000 })
  const drawn = (t) =>
    until(`${t.name} is drawn`, async () => /P\d+#/.test(await screen(t)), 120000, 20)
  const tab = (t) =>
    o.page
      .locator(`[data-testid="sortable-tab"][data-tab-id="${t.tabId}"]`)
      .first()
      .click({ timeout: 10000 })
  // By the handle from before, which stays the same; looking it up first would wait until the tabs are back.
  const statusOf = async (t) => {
    t.handle ??= await handle(o, t)
    const v = (await o.rpc('terminal.agentStatus', { terminal: t.handle }, 5000)).agentStatus
    return { status: v?.status ?? null, running: v?.isRunningAgent }
  }
  /** Without waiting for the rest, so that the hidden ones are still restoring. */
  const reopen = async () => {
    o.page = null
    const opening = o.open()
    opening.catch(() => {})
    await until('a window', () => o.page, 120000, 20)
    // In an object, or awaiting this would wait for the whole opening.
    return { p: opening }
  }
  const service = () => {
    const d = o.daemons()
    need(d.length === 1, `services ${j(d)}`)
    return d[0]
  }
  try {
    L.install(VERSION[0])
    await o.open()
    await sleep(3000)
    await clear(o)
    for (let i = 1; i <= SIZE; i++) {
      T.push(await make(o, `t${i}`))
    }
    for (const t of T) {
      const title = name.startsWith('agent') ? TITLES[t.name] : undefined
      await send(o, t, cmd(node, join(L.HERE, 'spill.cjs'), o.x, t.name, ...(title ? [title] : [])))
    }
    await until('all started', () => T.every((t) => count(f(t, 'at'))), 90000, 500)
    const V = T.at(-1)
    await pick(o, V.tabId)
    await sleep(8000)
    const agents = name.startsWith('agent') ? T.filter((t) => TITLES[t.name]) : []
    r.before = {}
    for (const t of agents) {
      r.before[t.name] = await statusOf(t)
    }
    need(
      !agents.length || Object.values(r.before).every((v) => v.status),
      `no agent status ${j(r.before)}`
    )
    need(!(await o.quit()).forced, 'the app did not quit')
    fs.writeFileSync(join(o.x, 'go'), '')
    await until('all wrote', () => T.every((t) => count(f(t, 'at')) >= 90000), 400000, 500)
    await sleep(5000)
    const old = service()
    L.install(VERSION[1])
    let opening = await reopen()
    if (name === 'typed') {
      await drawn(V)
      await o.page
        .locator(`.terminal-pane-root[data-terminal-tab-id="${V.tabId}"] .xterm`)
        .first()
        .click()
      await o.page.keyboard.type(TYPED)
      await sleep(3000)
      r.typed = text(f(V, 'keys'))
      wrong(r.typed === TYPED, `typed ${j(r.typed)}`)
      wrong(!T.some((t) => t !== V && text(f(t, 'keys'))), 'keys in another terminal')
    } else if (name === 'switch') {
      await drawn(V)
      const from = Date.now()
      await tab(T[10])
      await sleep(120)
      await tab(T[3])
      await drawn(T[3])
      r.switchedMs = Date.now() - from
      await o.page
        .locator(`.terminal-pane-root[data-terminal-tab-id="${T[3].tabId}"] .xterm`)
        .first()
        .click()
      await o.page.keyboard.type(TYPED)
      await sleep(3000)
      wrong(text(f(T[3], 'keys')) === TYPED, `typed ${j(text(f(T[3], 'keys')))}`)
      wrong(!T.some((t) => t !== T[3] && text(f(t, 'keys'))), 'keys in another terminal')
    } else if (name === 'several') {
      // One after another, faster than each is restored.
      await drawn(V)
      for (const t of T.slice(0, 12)) {
        await tab(t)
        await sleep(300)
      }
      await drawn(T[11])
    } else if (name === 'quit' || name === 'again') {
      await drawn(V)
      o.main ??= await o.app.evaluate(() => process.pid)
      const q = await o.quit()
      r.quitMs = q.ms
      wrong(!q.forced, 'the app did not quit')
      await opening.p.catch(() => {})
      if (name === 'again') {
        L.install(VERSION[0])
      }
      opening = await reopen()
      await drawn(V)
    } else if (name.startsWith('agent')) {
      const seen = (r.seen = Object.fromEntries(agents.map((t) => [t.name, []])))
      const since = Date.now()
      let drawnAt = 0
      drawn(V).then(
        () => (drawnAt = Date.now()),
        () => {}
      )
      while (Date.now() - since < 25000) {
        for (const t of agents) {
          const v = await statusOf(t).catch((e) => String(e).slice(0, 80))
          if (j(v) !== j(seen[t.name].at(-1)?.[1])) {
            seen[t.name].push([Date.now() - o.openedAt, v])
          }
        }
        await sleep(30)
      }
      r.drawnMs = drawnAt && drawnAt - o.openedAt
      for (const t of agents) {
        // A silent agent that was working may count as idle after a while; the other never as working.
        const known = seen[t.name].map(([, v]) => v).filter((v) => v.status),
          ends = seen[t.name].at(-1)?.[1]
        const allowed = TITLES[t.name].startsWith('⠐') ? ['working', 'idle'] : ['idle']
        wrong(
          ends?.running && known.length && known.every((v) => allowed.includes(v.status)),
          `${t.name} ${j(seen[t.name])}`
        )
      }
    }
    await opening.p
    await sleep(12000)
    const now = service()
    wrong(now.pid !== old.pid && !alive(old.pid), 'the old service was kept')
    r.service = now.app
    fs.writeFileSync(join(o.x, 'stop'), '')
    await until('all ended', () => T.every((t) => text(f(t, 'last'))), 60000, 500)
    await sleep(3000)
    r.lines = []
    for (const t of T) {
      const written = JSON.parse(text(f(t, 'last'))).n
      const got = (await contents(o, t.tabId)).lines.map((l) => l[0])
      const l = { name: t.name, written, ...lines(got, 'P', wordOf(t.name)) }
      r.lines.push(l)
      wrong(
        !l.missing &&
          !l.repeated &&
          !l.backward &&
          !l.foreign &&
          l.last === written &&
          l.end === written,
        `lines ${j(l)}`
      )
      wrong(side !== 'fix' || l.kept >= 4900, `${t.name} kept ${l.kept}`)
    }
    wrong(!T.some((t) => !alive(t.pid)), 'a shell is gone')
    // A restore that ran out of its 5 s shows the short screen instead of the history.
    r.late = o.log.split('snapshot overlay deadline exceeded').length - 1
    wrong(side !== 'fix' || !r.late, `${r.late} restores ran out of time`)
    const left = join(o.ud, 'daemon')
    r.files = fs.readdirSync(left, { recursive: true }).filter((x) => /ho-bundle/.test(String(x)))
    wrong(!r.files.length, `handover files left ${r.files}`)
    r.done = true
  } catch (e) {
    r.stopped = String(e.stack ?? e).slice(0, 700)
    await o.shot(`order-${side}-${name}`)
  } finally {
    fs.writeFileSync(join(OUT, `order-${side}-${name}-app.log`), o.log.slice(-2e6))
    o.destroy()
    for (const t of T) {
      L.kill(+text(f(t, 'spillpid')))
      L.kill(t.pid)
    }
    fs.writeFileSync(join(OUT, `order-${side}-${name}.json`), JSON.stringify(r, null, 1))
    await sleep(2000)
  }
  const ok = r.done && !r.wrong.length
  say(
    'ROW',
    side,
    name,
    ok ? 'PASS' : 'FAIL',
    r.stopped ?? j(r.wrong),
    j(
      {
        kept: r.lines && [
          Math.min(...r.lines.map((l) => l.kept)),
          Math.max(...r.lines.map((l) => l.kept))
        ],
        switched: r.switchedMs,
        quit: r.quitMs,
        before: r.before,
        seen: r.seen,
        files: r.files,
        late: r.late
      },
      3000
    )
  )
  return ok
}
let all = true
for (const name of rows) {
  all = (await row(name)) && all
}
process.exit(all ? 0 : 1)
