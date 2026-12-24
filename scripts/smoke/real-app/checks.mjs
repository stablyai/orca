// The checks, in the order they run. Each returns { status: 'pass' | 'fail' | 'skip', detail }.
import { sleep, waitUntilReady } from '../../../config/scripts/quibo-cdp-smoke-ready.mjs'
import { checkAnnouncements } from './announcements.mjs'
import { fail, openSection, pass, skip } from './check-helpers.mjs'
import { describeOpenDialog, findOpenDialog } from './dialogs.mjs'
import { checkFactory } from './factory.mjs'

const AGENTS_VIEW = '[data-testid="quibo-agents-view"]'
const TASKS_VIEW = '[data-testid="quibo-tasks-view"]'
const HOME_VIEW = '[data-testid="quibo-control-room-home"]'
const NEEDS_YOU_VIEW = '[data-testid="quibo-needs-you-view"]'
const MAX_DARK_LUMINANCE = 0.2
const MIN_DRAG_WIDTH_PX = 40
// The screen follows the engine every 10 s, so a mismatch only counts once it outlasts that.
const WORKERS_SETTLE_MS = 15_000

const isThisComputer = (page) =>
  page.evaluate(() =>
    Boolean(
      document
        .querySelector('[data-testid="quibo-computer-switcher"]')
        ?.textContent.endsWith('· Local')
    )
  )

async function checkHome({ page, timeoutMs, settleMs }) {
  // Leaves Home first, so that Home really mounts again.
  const away = await openSection(page, 'needs-you', NEEDS_YOU_VIEW, timeoutMs)
  const pending = away ?? (await openSection(page, 'home', HOME_VIEW, timeoutMs))
  await sleep(settleMs)
  return pending ? fail(pending) : pass('Home rendered')
}

const LIVE_SESSION = `${AGENTS_VIEW} [data-agent-live]:not([data-agent-waiting])`

// Only the selected organisation's sessions count. An agent that waits for a person is not live, in the engine's count or as a session.
function readAgentCounts(liveSession) {
  const firstNumber = (node) => Number(node?.textContent.match(/\d+/)?.[0] ?? Number.NaN)
  const badge = document.querySelector('[data-testid="quibo-sidebar-agents-running"]')
  const statusBar = document.querySelector('[data-quibo-status-bar]')
  const tile = document.querySelector('[data-testid^="quibo-org-tile-"][aria-current="true"]')
  return {
    orgId: tile?.dataset.testid.replace('quibo-org-tile-', '') ?? null,
    openSessions: document.querySelectorAll(`${liveSession}[data-agent-owner="org"]`).length,
    shown: {
      'Home agents': firstNumber(
        document.querySelector('[data-testid="quibo-home-agents-active"]')
      ),
      'sidebar workers': firstNumber(
        document.querySelector('[data-testid="quibo-sidebar-workers"]')
      ),
      // The badge is not rendered at zero.
      'Agents badge': firstNumber(badge) || 0,
      'Agents page': firstNumber(document.querySelector('[data-testid="quibo-agents-counts"]')),
      'status bar agents': firstNumber([...(statusBar?.querySelectorAll('button') ?? [])].at(-1))
    }
  }
}

async function readEngineRunning(page, orgId) {
  return page.evaluate(async (id) => {
    const reply = await window.api.runtime.call({ method: 'quibo.listOrgs' })
    const org = reply.ok === false ? null : reply.result?.find((entry) => entry.id === id)
    return org?.runningAgentsCount ?? null
  }, orgId)
}

async function checkWorkers({ page, timeoutMs }) {
  const home = await openSection(page, 'home', HOME_VIEW, timeoutMs)
  if (home) {
    return fail(home)
  }
  if (!(await isThisComputer(page))) {
    return skip('select “This computer” in the status bar: its engine is the one compared')
  }
  let live = null
  const mismatch = await waitUntilReady(async () => {
    const { orgId, openSessions, shown } = await page.evaluate(readAgentCounts, LIVE_SESSION)
    const running = orgId === null ? 0 : await readEngineRunning(page, orgId)
    if (running === null) {
      return 'the engine did not report the selected organisation'
    }
    live = Math.max(running, openSessions)
    const wrong = Object.entries(shown).filter(([, count]) => count !== live)
    if (wrong.length === 0) {
      return null
    }
    const seen = wrong.map(([name, count]) =>
      Number.isNaN(count) ? `${name} not on screen` : `${name} shows ${count}`
    )
    return `${live} live agents (${running} running, ${openSessions} sessions), but ${seen.join(', ')}`
  }, WORKERS_SETTLE_MS)
  return mismatch ? fail(mismatch) : pass(`${live} live agents everywhere`)
}

function readTerminalBackgrounds(agentsView) {
  const opaqueBackground = (node) => {
    for (let at = node; at; at = at.parentElement) {
      const [red, green, blue, alpha = 1] = getComputedStyle(at)
        .backgroundColor.match(/[\d.]+/g)
        .map(Number)
      if (alpha > 0.5) {
        return [red, green, blue]
      }
    }
    return [255, 255, 255]
  }
  return [...document.querySelectorAll(`${agentsView} .xterm`)].map((terminal) => ({
    visible: terminal.checkVisibility(),
    colors: [terminal.querySelector('.xterm-screen') ?? terminal, terminal.parentElement].map(
      opaqueBackground
    )
  }))
}

function luminance([red, green, blue]) {
  return (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255
}

// The tabs are in the page while the lists show, so no ticket has to be unfolded.
function openSession({ liveSession, index }) {
  document.querySelectorAll(liveSession)[index]?.click()
}

async function checkTerminalTheme({ page, timeoutMs, settleMs }) {
  const pending = await openSection(page, 'agents', AGENTS_VIEW, timeoutMs)
  if (pending) {
    return fail(pending)
  }
  const openSessions = await page.locator(LIVE_SESSION).count()
  if (openSessions === 0) {
    return skip('no open session, so there is no terminal pane to check')
  }
  let terminals = []
  let missing = 'no terminal pane on screen'
  // A session can show a chat instead of a terminal, so try the next one.
  for (let index = 0; index < openSessions && missing; index += 1) {
    await page.evaluate(openSession, { liveSession: LIVE_SESSION, index })
    missing = await waitUntilReady(async () => {
      terminals = await page.evaluate(readTerminalBackgrounds, AGENTS_VIEW)
      return terminals.some((terminal) => terminal.visible) ? null : 'no terminal pane on screen'
    }, timeoutMs / openSessions)
  }
  if (missing) {
    return fail(missing)
  }
  await sleep(settleMs)
  terminals = await page.evaluate(readTerminalBackgrounds, AGENTS_VIEW)
  const light = terminals.flatMap((t) => t.colors).find((c) => luminance(c) > MAX_DARK_LUMINANCE)
  return light
    ? fail(`terminal pane background is light: rgb(${light.join(', ')})`)
    : pass(`${terminals.length} terminal pane(s) dark`)
}

function readDragRegion() {
  const region = (node) => getComputedStyle(node).getPropertyValue('-webkit-app-region')
  const bar = document.querySelector('[data-quibo-topbar]')
  if (!bar) {
    return { region: 'top bar not found', width: 0 }
  }
  const box = bar.getBoundingClientRect()
  const middle = box.top + box.height / 2
  // Any no-drag box cuts the drag region, also one that only floats over the bar.
  const cuts = [...document.querySelectorAll('*')]
    .filter((node) => region(node) === 'no-drag')
    .map((node) => node.getBoundingClientRect())
    .filter((cut) => cut.width > 0 && cut.top <= middle && cut.bottom >= middle)
    .sort((a, b) => a.left - b.left)
  let width = 0
  let from = box.left
  for (const cut of [...cuts, { left: box.right, right: box.right }]) {
    width = Math.max(width, Math.min(cut.left, box.right) - from)
    from = Math.max(from, cut.right)
  }
  return { region: region(bar), width: Math.round(width) }
}

/** Nudges the window towards free space and puts it back; it never shows or focuses it. */
async function nudgeWindow() {
  const STEP = 12
  const [left, top] = [screenX, screenY]
  const { availLeft, availTop, availWidth, availHeight } = screen
  // Chromium clamps scripted moves to the screen, so a window that fills it cannot be nudged.
  const [toLeft, toTop] = [
    [left + STEP, top],
    [left - STEP, top],
    [left, top + STEP],
    [left, top - STEP]
  ].find(
    ([x, y]) =>
      x >= availLeft &&
      y >= availTop &&
      x + outerWidth <= availLeft + availWidth &&
      y + outerHeight <= availTop + availHeight
  ) ?? [null, null]
  if (toLeft === null) {
    return 'no room'
  }
  const moveTo = async (x, y) => {
    window.moveTo(x, y)
    for (let tries = 0; tries < 20 && (screenX !== x || screenY !== y); tries++) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    return screenX === x && screenY === y
  }
  const moved = await moveTo(toLeft, toTop)
  const returned = await moveTo(left, top)
  return moved && returned ? 'moved' : 'did not move'
}

async function checkTopBar({ page }) {
  const { region, width } = await page.evaluate(readDragRegion)
  if (region !== 'drag') {
    return fail(`top bar -webkit-app-region is “${region}”, not “drag”`)
  }
  if (width < MIN_DRAG_WIDTH_PX) {
    const dialog = await findOpenDialog(page)
    return fail(
      dialog ? describeOpenDialog(dialog) : `only ${width}px of the top bar can be dragged`
    )
  }
  const nudge = await page.evaluate(nudgeWindow)
  if (nudge === 'did not move') {
    return fail('the window did not move')
  }
  return pass(
    `${width}px drag area, ${nudge === 'moved' ? 'window moves' : 'window fills the screen, so not moved'}`
  )
}

function readTasksList({ view, titles }) {
  const root = document.querySelector(view)
  const alert = root.querySelector('[role="alert"]')
  if (alert) {
    return `Tasks shows an error: ${alert.querySelector('span')?.textContent}`
  }
  const rows = [...root.querySelectorAll('button[aria-selected] span.truncate.font-medium')].map(
    (node) => node.textContent.trim()
  )
  const missing = titles.filter((title) => !rows.includes(title.trim())).length
  return missing ? `${missing} of ${titles.length} Notion tasks are not in the list` : null
}

async function checkTasks({ page, timeoutMs, settleMs }) {
  const home = await openSection(page, 'home', HOME_VIEW, timeoutMs)
  if (home) {
    return fail(home)
  }
  if (!(await isThisComputer(page))) {
    return skip('select “This computer” in the status bar: its Notion tasks are the ones compared')
  }
  // The app lists Notion tasks only for this organisation (QuiboTasksView).
  const hasNotionOrg = await page.evaluate(() => {
    const tile = [...document.querySelectorAll('[data-testid^="quibo-org-tile-"]')].find((node) =>
      node.getAttribute('aria-label').toLowerCase().includes('learning heroes')
    )
    tile?.click()
    return Boolean(tile)
  })
  if (!hasNotionOrg) {
    return skip('no Notion-backed organisation on this computer')
  }
  const pending = await openSection(page, 'tasks', TASKS_VIEW, timeoutMs)
  if (pending) {
    return fail(pending)
  }
  const reply = await page.evaluate(() => window.api.notion.listTasks({ repoId: null }))
  if (!reply.ok) {
    return fail(`Notion tasks did not load: ${reply.error}`)
  }
  // Tasks hides finished tickets by default ("Show finished"), so done Notion tasks are not listed.
  const titles = reply.tasks.filter((task) => task.bucket !== 'done').map((task) => task.title)
  if (titles.length === 0) {
    return skip('the Notion board has no unfinished tasks on its first page')
  }
  const wrong = await waitUntilReady(
    () => page.evaluate(readTasksList, { view: TASKS_VIEW, titles }),
    timeoutMs
  )
  await sleep(settleMs)
  return wrong ? fail(wrong) : pass(`${titles.length} Notion tasks listed`)
}

export const CHECKS = [
  { id: 'home', name: 'Home loads without console errors', run: checkHome },
  { id: 'workers', name: 'Workers count matches live agents', run: checkWorkers },
  { id: 'terminal-theme', name: 'Agents terminal pane is dark', run: checkTerminalTheme },
  { id: 'top-bar', name: 'Top bar drags the window', run: checkTopBar },
  // Before Tasks, which may select another organisation.
  { id: 'factory', name: 'Factory tabs load', run: checkFactory },
  { id: 'tasks', name: 'Tasks loads Notion tasks', run: checkTasks },
  { id: 'announcements', name: 'No Orca tips or announcements', run: checkAnnouncements }
]
