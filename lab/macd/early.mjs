// SCRATCH, CI only: RULE.txt EARLY. A tab asked for while the window still loads: is the tab in front ever blank, and does a click bring the live one up?
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import * as m from './mac-app.mjs'

const { LAB, UD, DOMAIN, WORK, say, verdict, sh, until, alive, file } = m
const VERSIONS = process.env.NEW.split(',')
const ORDER = [0, 1, 1, 0, 0, 1, 1, 0]
// After the first list that answers; 0 is as early as the app takes a request at all.
const WAITS = [0, 0, 200, 400, 700]
const SHOWN = { ORCA_BACKGROUND_LAUNCH: '' }
const SHOTS = join(LAB, 'shots')
mkdirSync(SHOTS, { recursive: true })
// Node only, so the Bun helper must never be fetched.
m.serveHelper('http://127.0.0.1:9/none')

const list = () => m.cli(['terminal', 'list', '--json'], 20_000).result?.terminals ?? []
const show = (handle) => m.cli(['terminal', 'switch', '--terminal', handle, '--json'], 20_000)
const tail = (id) => id?.split('@@').at(-1)
const words = (name) => {
  try {
    return readFileSync(file(name), 'utf8').trim().split(' ').map(Number)
  } catch {
    return []
  }
}
let count = 0
const probe = () => {
  const name = `e${++count}`
  return { name, text: `echo $$ $PPID > ${file(name)}` }
}

async function inPage(steps) {
  const target = await until(
    async () =>
      (
        await fetch('http://127.0.0.1:9333/json').then(
          (r) => r.json(),
          () => []
        )
      ).find((t) => t.type === 'page' && !t.url.startsWith('devtools')),
    30_000
  )
  if (!target) {
    throw new Error('no window')
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((ok, no) => {
    ws.onopen = ok
    ws.onerror = no
  })
  const waiting = new Map()
  ws.onmessage = (e) => {
    const x = JSON.parse(e.data)
    waiting.get(x.id)?.(x.result ?? { error: x.error })
  }
  let id = 0
  const call = (method, params = {}) =>
    new Promise((ok) => {
      setTimeout(ok, 20_000, { error: 'no answer' }).unref()
      waiting.set(++id, ok)
      ws.send(JSON.stringify({ id, method, params }))
    })
  try {
    return await steps(call)
  } finally {
    ws.close()
  }
}

/** What a person sees: the tab in front in the strip, and every terminal pane that is on screen. */
const LOOK = `(() => {
  const box = (e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round) }
  return {
    visibility: document.visibilityState,
    tabs: [...document.querySelectorAll('[data-testid="sortable-tab"]')].map((e) => ({
      id: e.dataset.tabId, name: e.innerText.trim().slice(0, 20), active: e.dataset.active === 'true', box: box(e) })),
    panes: [...document.querySelectorAll('.terminal-pane-root[data-terminal-tab-id]')].map((e) => ({
      id: e.dataset.terminalTabId, box: box(e), visible: e.checkVisibility({ visibilityProperty: true }) && e.getBoundingClientRect().width > 0,
      text: [...e.querySelectorAll('.xterm-rows')].filter((x) => x.checkVisibility()).map((x) => x.innerText.replaceAll('\\u00a0', ' ')).join('\\n') }))
  }
})()`
const look = async (call) =>
  (await call('Runtime.evaluate', { expression: LOOK, returnByValue: true })).result?.value
const marker = (t) => `MARK-${t.title}-42`
const tabOf = (seen, t) => seen?.tabs.find((x) => x.id === t.tabId)
const inFront = (seen, t) => Boolean(tabOf(seen, t)?.active)
/** The tab in front shows its own terminal, with its own text. */
const filled = (seen, t) =>
  Boolean(seen?.panes.some((p) => p.id === t.tabId && p.visible && p.text.includes(marker(t))))
const brief = (seen) =>
  seen && {
    visibility: seen.visibility,
    tabs: seen.tabs.map((t) => `${t.name}${t.active ? '*' : ''}`),
    panes: seen.panes.map((p) => ({ ...p, id: p.id.slice(0, 8), text: p.text.trim().slice(-80) }))
  }
const shoot = async (call, name) => {
  const shot = await call('Page.captureScreenshot', { format: 'png' })
  if (shot.data) {
    writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(shot.data, 'base64'))
  }
}
async function clickAt(call, [x, y, width, height]) {
  const at = { x: x + width / 2, y: y + height / 2, button: 'left', clickCount: 1 }
  await call('Input.dispatchMouseEvent', { ...at, type: 'mouseMoved', button: 'none' })
  await call('Input.dispatchMouseEvent', { ...at, type: 'mousePressed' })
  await call('Input.dispatchMouseEvent', { ...at, type: 'mouseReleased' })
}
/** Clicks the tab, then its pane, and types. */
async function clickAndType(call, t) {
  await clickAt(call, tabOf(await look(call), t).box)
  const from = Date.now()
  const up = await until(
    async () => {
      const seen = await look(call)
      return inFront(seen, t) && filled(seen, t) ? seen : null
    },
    15_000,
    100
  )
  const ms = Date.now() - from
  if (!up) {
    return { up: false, ms, seen: brief(await look(call)) }
  }
  await clickAt(call, up.panes.find((p) => p.id === t.tabId).box)
  const p = probe()
  await call('Input.insertText', { text: p.text })
  for (const type of ['keyDown', 'keyUp']) {
    await call('Input.dispatchKeyEvent', {
      type,
      key: 'Enter',
      code: 'Enter',
      windowsVirtualKeyCode: 13,
      ...(type === 'keyDown' && { text: '\r' })
    })
  }
  const pid = await until(() => words(p.name)[0], 15_000, 100)
  return { up: true, ms, pid, right: pid === t.shell }
}

async function create(title) {
  const made = m.cli([
    'terminal',
    'create',
    '--worktree',
    `path:${WORK}`,
    '--title',
    title,
    '--json'
  ])
  const { handle } = made.result?.terminal ?? {}
  const p = probe()
  const pids = await until(
    async () => {
      const text = `${p.text}; echo MARK-${title}-$((40+2))`
      m.cli(['terminal', 'send', '--terminal', handle, '--text', text, '--enter', '--json'])
      await until(() => words(p.name).length, 5000, 100)
      return words(p.name).length ? words(p.name) : null
    },
    30_000,
    1000
  )
  const pty = readFileSync(join(UD, 'logs', 'daemon.log'), 'utf8')
    .split('\n')
    .filter((l) => l.includes('"session-created"'))
    .map((l) => JSON.parse(l))
    .findLast((e) => pids?.includes(e.pid))?.sessionId
  const rows = list().filter((r) => pty && tail(r.ptyId) === tail(pty))
  if (rows.length !== 1) {
    throw new Error(
      `UNANSWERED: ${title} is not matched to one terminal: ${JSON.stringify(made).slice(0, 300)}`
    )
  }
  return { title, pty, tabId: rows[0].tabId, handle: rows[0].handle, shell: pids[0] }
}

/** The same launchd job as m.open, without its wait for the CLI. */
function relaunch() {
  sh(`/bin/launchctl bootout ${DOMAIN}/orca-lab-app 2>/dev/null; sleep 1`)
  appendFileSync(join(LAB, 'app-log.txt'), `\n######## relaunch ${new Date().toISOString()}\n`)
  sh(`/bin/launchctl bootstrap ${DOMAIN} ${join(LAB, 'app.plist')}`)
  return Date.now()
}

const totals = Object.fromEntries(
  VERSIONS.map((v) => [v, { asked: 0, lost: 0, blank: 0, clickFailed: 0, unanswered: 0 }])
)
async function once(version, tag, wait, { front, live }) {
  const total = totals[version]
  show(front.handle)
  const ready = await inPage((call) =>
    until(async () => {
      const seen = await look(call)
      return inFront(seen, front) && filled(seen, front)
    }, 15_000)
  )
  if (!ready) {
    throw new Error('UNANSWERED: the other tab was not in front before the quit')
  }
  await delay(1500)
  await m.quit()
  const from = relaunch()
  const row = await until(() => list().find((r) => tail(r.ptyId) === tail(live.pty)), 60_000, 20)
  if (!row) {
    throw new Error('UNANSWERED: the live terminal is not listed')
  }
  const listed = Date.now() - from
  await delay(wait)
  const askedAt = Date.now() - from
  let tries = 0
  await until(
    () => {
      tries++
      return show(row.handle).result?.focus?.navigated
    },
    20_000,
    20
  )
  const answeredAt = Date.now() - from
  await inPage(async (call) => {
    let current
    const settledFrom = Date.now()
    // Six quiet seconds first: a tab that is in front only for a moment is not judged.
    await delay(6000)
    const whole = await until(
      async () => {
        const seen = await look(call)
        current = [front, live].find((t) => inFront(seen, t))
        return current && filled(seen, current) ? seen : null
      },
      15_000,
      250
    )
    const seen = whole ?? (await look(call))
    const lost = current !== live
    total.asked++
    total.lost += lost ? 1 : 0
    say(
      'ASKED',
      tag,
      JSON.stringify({
        wait,
        listed,
        askedAt,
        answeredAt,
        tries,
        front: current?.title,
        lost,
        filledAfter: Date.now() - settledFrom
      })
    )
    if (lost || !whole || tag.endsWith(' 0')) {
      say('  seen', JSON.stringify(brief(seen)))
      await shoot(call, tag.replaceAll(/\W+/g, '-'))
    }
    total.blank += whole ? 0 : 1
    verdict(
      whole,
      `${tag}: the tab in front shows its terminal`,
      current?.title ?? 'no tab in front'
    )
    if (!lost) {
      // Away first, so the click has something to bring up.
      await clickAt(call, tabOf(seen, front).box)
      await until(async () => inFront(await look(call), front), 10_000, 100)
    }
    const typed = await clickAndType(call, live)
    const good = typed.up && typed.right && alive(live.shell)
    if (!good) {
      await shoot(call, `${tag.replaceAll(/\W+/g, '-')}-click`)
    }
    total.clickFailed += good ? 0 : 1
    verdict(
      good,
      `${tag}: a click brings the live terminal up and it takes typing`,
      JSON.stringify(typed)
    )
  })
}

say(sh('sw_vers -productVersion'), process.arch, VERSIONS.join(' and '))
for (const [block, which] of ORDER.entries()) {
  const version = VERSIONS[which]
  say(`######## block ${block}, ${version}`)
  let pair
  try {
    m.install(version)
    await m.profile({ terminalGpuAcceleration: 'off' })
    m.policy(1000, true)
    await m.open(SHOWN)
    m.cli(['repo', 'add', '--path', WORK, '--json'])
    pair = { front: await create('front'), live: await create('live') }
  } catch (error) {
    verdict(false, `block ${block}: UNANSWERED, its set-up failed`, error.stack)
    totals[version].unanswered += WAITS.length
    continue
  }
  for (const [i, wait] of WAITS.entries()) {
    const tag = `${version} block ${block} ${i}`
    try {
      await once(version, tag, wait, pair)
    } catch (error) {
      totals[version].unanswered++
      verdict(false, `${tag}: UNANSWERED`, error.stack)
      if (!m.appPid()) {
        await m.open(SHOWN)
      }
    }
  }
}
say('TOTALS', JSON.stringify(totals))
await m.stopEverything()
process.exit(m.failures() ? 1 : 0)
