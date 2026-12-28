// The measured windows. Each drives the app the way a user or agent does, then the probes read the counters.
import fs from 'node:fs'
import path from 'node:path'
import {
  armDomClock,
  cancelDomClock,
  dismissFloatingNotices,
  dispatchClick,
  finishDomClock,
  surfaceVisiblePredicate
} from './fleet-gate-clocks.mjs'
import { openChats, setupChatOpen } from './fleet-gate-chat-open.mjs'
import { measureCombinedLoadWindow, runCombinedLoad } from './fleet-gate-combined-load.mjs'
import { percentile, summarizeEchoLatencies } from './fleet-gate-combined-load-typing.mjs'
import { windowMetrics } from './fleet-gate-report.mjs'

const STREAM_PANES = 10
const STREAM_EVENTS_PER_SECOND = 20
const TYPING_CHARS_PER_SECOND = 10
const SWITCH_INTERVAL_MS = 1_000
// A window whose workload mostly didn't happen measures nothing; above this share missed, the run is incomplete.
const MAX_MISSED_SHARE = 0.2

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// A cloned seed keeps the seeding launch's endpoint beside this launch's; only the newest has a live token.
function findHookEndpoint(root) {
  if (!fs.existsSync(root)) {
    return null
  }
  let newest = null
  for (const entry of fs.readdirSync(root, { withFileTypes: true, recursive: true })) {
    if (entry.isFile() && (entry.name === 'endpoint.env' || entry.name === 'endpoint.cmd')) {
      const full = path.join(entry.parentPath, entry.name)
      const mtimeMs = fs.statSync(full).mtimeMs
      if (!newest || mtimeMs > newest.mtimeMs) {
        newest = { full, mtimeMs }
      }
    }
  }
  return newest?.full ?? null
}

function readHookEndpoint(userDataDir) {
  const file = findHookEndpoint(path.join(userDataDir, 'agent-hooks'))
  if (!file) {
    return null
  }
  const values = Object.fromEntries(
    fs
      .readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim().replace(/^set\s+/i, ''))
      .filter(Boolean)
      .map((line) => {
        const [key, ...rest] = line.split('=')
        return [key, rest.join('=')]
      })
  )
  return values.ORCA_AGENT_HOOK_PORT ? values : null
}

// One agent turn as Claude's hook script reports it.
const TURN = [
  { hook_event_name: 'UserPromptSubmit', prompt: 'fleet gate turn' },
  { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } },
  { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } },
  { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: 'README.md' } },
  { hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: 'README.md' } },
  { hook_event_name: 'Stop', last_assistant_message: 'done' }
]

/** Real terminal panes (tab + its layout leaf), so hook statuses bind to tabs the way a running agent's do. */
async function terminalPanes(page, count, onePerWorkspace = false) {
  return page.evaluate(
    ({ limit, distinct }) => {
      const state = window.__store.getState()
      const panes = []
      for (const [worktreeId, tabs] of Object.entries(state.tabsByWorktree ?? {})) {
        for (const tab of Array.isArray(tabs) ? tabs : []) {
          const leafId = state.terminalLayoutsByTabId?.[tab.id]?.activeLeafId
          const taken = distinct && panes.some((pane) => pane.worktreeId === worktreeId)
          if (leafId && !taken && panes.length < limit) {
            panes.push({ worktreeId, paneKey: `${tab.id}:${leafId}` })
          }
        }
      }
      return panes
    },
    { limit: count, distinct: onePerWorkspace }
  )
}

async function postHook(endpoint, pane, payload) {
  try {
    const response = await fetch(`http://127.0.0.1:${endpoint.ORCA_AGENT_HOOK_PORT}/hook/claude`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Orca-Agent-Hook-Token': endpoint.ORCA_AGENT_HOOK_TOKEN
      },
      body: JSON.stringify({
        paneKey: pane.paneKey,
        tabId: pane.paneKey.split(':')[0],
        worktreeId: pane.worktreeId,
        env: endpoint.ORCA_AGENT_HOOK_ENV,
        version: endpoint.ORCA_AGENT_HOOK_VERSION,
        payload: { session_id: `fleet-gate-${pane.paneKey}`, ...payload }
      })
    })
    return response.status === 204
  } catch {
    return false
  }
}

// Setup, not measured: startup dialogs and floating intro/notice cards trap focus or cover sidebar cards.
export async function closeStartupDialogs(page, incomplete) {
  const open = () => page.evaluate(() => Boolean(document.querySelector('[role="dialog"]')))
  for (let attempt = 0; attempt < 5 && (await open()); attempt += 1) {
    await page.keyboard.press('Escape')
    await sleep(500)
  }
  await dismissFloatingNotices(page)
  if (await open()) {
    incomplete.push('a startup dialog stayed open: it would take the typed keys')
  }
}

/**
 * Setup, not measured: answer the worktree-cards intro and keep classic cards. Builds that have the intro (#43028)
 * otherwise preview the new cards on a profile that never answered it, so OLD and NEW would click different things.
 */
export async function pinClassicWorktreeCards(page) {
  return page.evaluate(async () => {
    const state = window.__store.getState()
    state.markWorktreeCardsIntroNoticeSeen?.()
    // null is what the intro's own dismiss sets; 'classic' would keep the note open as a preview.
    state.setWorktreeCardsIntroChoice?.(null)
    if (state.settings?.experimentalNewWorktreeCardStyle) {
      await state.updateSettings({ experimentalNewWorktreeCardStyle: false })
    }
    await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 100)))
    const after = window.__store.getState()
    if (document.querySelector('[data-worktree-cards-intro]')) {
      return 'intro still open'
    }
    return after.worktreeCardsIntroChoice === 'new' ||
      after.settings?.experimentalNewWorktreeCardStyle === true
      ? 'new cards'
      : 'classic'
  })
}

/** Setup, not measured: one finished agent turn on every seeded terminal, like a fleet of idle agents. */
export async function seedAgentStatuses({ page, userDataDir, count }) {
  const endpoint = readHookEndpoint(userDataDir)
  if (!endpoint) {
    return { panes: 0, note: 'no agent hook endpoint' }
  }
  const panes = await terminalPanes(page, count)
  let failed = 0
  for (const pane of panes) {
    for (const payload of [TURN[0], TURN.at(-1)]) {
      if (!(await postHook(endpoint, pane, payload))) {
        failed += 1
      }
    }
  }
  return { panes: panes.length, failed }
}

async function streamAgentStatus({ page, userDataDir, windowMs }) {
  const endpoint = readHookEndpoint(userDataDir)
  if (!endpoint) {
    return { note: 'no agent hook endpoint', undriven: 'no agent hook endpoint' }
  }
  // One pane per workspace: the workload is statuses across ten workspaces, not ten tabs of one.
  const panes = (await terminalPanes(page, STREAM_PANES, true)).map((pane) => ({
    ...pane,
    step: 0
  }))
  if (panes.length < STREAM_PANES) {
    return {
      note: `only ${String(panes.length)} workspaces with a terminal to stream into`,
      undriven: `${String(panes.length)} of ${String(STREAM_PANES)} workspaces with a terminal`
    }
  }
  const started = Date.now()
  const deadline = started + windowMs
  let posted = 0
  let failed = 0
  while (Date.now() < deadline) {
    const pane = panes[posted % panes.length]
    const payload = TURN[pane.step % TURN.length]
    pane.step += 1
    if (!(await postHook(endpoint, pane, payload))) {
      failed += 1
    }
    posted += 1
    // Paced by the clock, so slow hook replies shrink the count (and show as incomplete) instead of hiding.
    await sleep(Math.max(0, started + (posted * 1_000) / STREAM_EVENTS_PER_SECOND - Date.now()))
  }
  const planned = Math.floor((windowMs / 1_000) * STREAM_EVENTS_PER_SECOND)
  const delivered = posted - failed
  return {
    note: `${posted} hook events over ${panes.length} terminal panes`,
    failed,
    undriven:
      delivered < planned * (1 - MAX_MISSED_SHARE)
        ? `${delivered} of ${planned} planned hook events delivered`
        : null
  }
}

// Setup, not measured: show a seeded workspace that has a terminal, so keys take the real PTY round trip.
async function showTerminalWorkspace(page) {
  await page.evaluate(() => {
    const state = window.__store.getState()
    const withTerminal = Object.entries(state.tabsByWorktree ?? {}).find(
      ([, tabs]) => Array.isArray(tabs) && tabs.length > 0
    )
    if (!withTerminal) {
      return
    }
    const [worktreeId, tabs] = withTerminal
    if (state.activeWorktreeId !== worktreeId) {
      state.setActiveWorktree(worktreeId)
    }
    // The terminal tab in front, not a chat: otherwise keys land in a composer and never reach a PTY.
    window.__store.getState().setActiveTab?.(tabs[0].id)
    window.__store.getState().setActiveTabType?.('terminal', worktreeId)
  })
  await sleep(3_000)
}

async function typeIntoComposer({ page, windowMs, useWindowLoadChecks = false }) {
  const target = await page.evaluate(() => {
    const visible =
      [...document.querySelectorAll('.xterm-helper-textarea')].find(
        (element) => element.closest('.xterm')?.getClientRects().length
      ) ??
      [...document.querySelectorAll('textarea, [contenteditable="true"]')].find((element) => {
        const rect = element.getBoundingClientRect()
        return rect.width > 0 && rect.height > 0
      })
    if (!visible) {
      return null
    }
    visible.setAttribute('data-fleet-gate-input', '1')
    return {
      label:
        visible.tagName.toLowerCase() +
        (visible.className ? `.${String(visible.className).split(' ')[0]}` : ''),
      terminal: visible.classList.contains('xterm-helper-textarea')
    }
  })
  if (!target) {
    return { note: 'no visible input', undriven: 'no visible input' }
  }
  // The focused editor itself: a rich-text composer can re-render the marked node while it is typed into.
  const textLength = () =>
    page.evaluate(() => {
      const focused = document.activeElement
      const element =
        focused?.closest?.('[contenteditable="true"], textarea') ??
        document.querySelector('[data-fleet-gate-input="1"]')
      return (element?.value ?? element?.textContent ?? '').length
    })
  await page.locator('[data-fleet-gate-input="1"]').first().focus()
  // Caret at the end with nothing selected, so every key adds a character instead of replacing a selection.
  await page.evaluate(() => {
    const element = document.querySelector('[data-fleet-gate-input="1"]')
    if (typeof element?.value === 'string') {
      element.setSelectionRange(element.value.length, element.value.length)
    } else if (element) {
      const range = document.createRange()
      range.selectNodeContents(element)
      range.collapse(false)
      window.getSelection()?.removeAllRanges()
      window.getSelection()?.addRange(range)
    }
  })
  const focusHolder = await page.evaluate(() => {
    const active = document.activeElement
    return active?.closest('[data-fleet-gate-input="1"], [contenteditable="true"], textarea')
      ? null
      : `${active?.tagName.toLowerCase() ?? 'nothing'}${active?.getAttribute('role') ? `[role=${active.getAttribute('role')}]` : ''}`
  })
  if (focusHolder) {
    return { note: `focus held by ${focusHolder}`, undriven: `focus held by ${focusHolder}` }
  }
  const lengthBefore = await textLength()
  // In mode runs, count terminal delivery via window pty:data echo with zero per-key CDP calls.
  // Legacy runs without mode flags keep main-process pty:write counting untouched.
  const ptyEchoInstalled =
    useWindowLoadChecks && target.terminal
      ? await page.evaluate(() => Boolean(globalThis.__fleetGateRenderer?.startTypingEcho?.()))
      : false
  const typingStarted = Date.now()
  const deadline = typingStarted + windowMs
  let typed = 0
  let ptyEchoed = 0
  try {
    while (Date.now() < deadline) {
      await page.keyboard.type(typed % 20 === 19 ? ' ' : 'a')
      typed += 1
      await sleep(
        Math.max(0, typingStarted + (typed * 1_000) / TYPING_CHARS_PER_SECOND - Date.now())
      )
    }
    if (ptyEchoInstalled) {
      const drainUntil = Date.now() + 500
      while (Date.now() < drainUntil) {
        const snap = await page.evaluate(() =>
          globalThis.__fleetGateRenderer?.snapshotTypingEcho?.()
        )
        ptyEchoed = Math.min(typed, snap?.echoed ?? ptyEchoed)
        if (ptyEchoed >= typed) {
          break
        }
        await sleep(50)
      }
    }
  } finally {
    if (ptyEchoInstalled) {
      await page.evaluate(() => globalThis.__fleetGateRenderer?.stopTypingEcho?.()).catch(() => {})
    }
  }
  const grew = (await textLength()) - lengthBefore
  const planned = Math.floor((windowMs / 1_000) * TYPING_CHARS_PER_SECOND)
  // Delivery is judged against the plan, not just the keys sent, so the two allowances can't compound.
  const enough = planned * (1 - MAX_MISSED_SHARE)
  const needed = Math.ceil(enough)
  return {
    note: ptyEchoInstalled
      ? `${String(typed)} keys into ${target.label} (${String(ptyEchoed)} echoed)`
      : `${String(typed)} keys into ${target.label}`,
    ...(ptyEchoInstalled ? { ptyEchoed } : {}),
    ptyWritesNeeded: target.terminal && !ptyEchoInstalled ? needed : 0,
    undriven:
      typed < enough
        ? `${String(typed)} of ${String(planned)} planned keys typed`
        : useWindowLoadChecks && target.terminal && !ptyEchoInstalled
          ? 'window terminal echo probe unavailable'
          : ptyEchoInstalled && ptyEchoed < enough
            ? `${String(ptyEchoed)} of ${String(needed)} needed keys reached the terminal`
            : !target.terminal && grew < enough
              ? `${String(grew)} of ${String(planned)} planned keys reached the input`
              : null,
    // Run by the runner after its snapshot: leave the draft empty so the next window starts the same way.
    cleanup: async () => {
      for (let index = 0; index < typed; index += 1) {
        await page.keyboard.press('Backspace')
      }
      // Let the echo of those keys drain before the next window's probes reset.
      await sleep(2_000)
    }
  }
}

// Same check as the workspace-switch paint benchmark: a full-window fixed layer above z 40 swallows card clicks.
// One cheap check per click (a full-page scan per click costs ~1 s at fleet scale and lands in the window):
// closes the setup-script tip, which floats over the workspace list, then hit-tests the target card's centre.
async function clearPathTo(page, id) {
  return page.evaluate((target) => {
    const layer = document.querySelector('[data-setup-script-prompt-layer]')
    const dismiss =
      layer?.querySelector('button[aria-label^="Dismiss"]') ?? layer?.querySelector('button')
    if (dismiss) {
      dismiss.click()
      return { path: 'tip' }
    }
    // The title, not the card centre: what sits at the centre differs by card style (e.g. an agent row).
    const card = target
      ? document.querySelector(`[data-worktree-id="${CSS.escape(target)}"]`)
      : null
    const surface =
      card?.querySelector('[data-worktree-title-inline-rename]') ??
      card?.querySelector('[data-worktree-card-surface]')
    const box = surface?.getBoundingClientRect()
    if (!box) {
      return { path: 'clear' }
    }
    const x = box.left + box.width / 2
    const y = box.top + box.height / 2
    const hit = document.elementFromPoint(x, y)
    return hit && surface.contains(hit) ? { path: 'clear', x, y } : { path: 'covered' }
  }, id)
}

// Setup before switch's window, not measured: full-window layers and fixed notices close on Escape.
async function dismissOverlays(page) {
  await dismissFloatingNotices(page)
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const blocked = await page.evaluate(() =>
      [...document.querySelectorAll('body *')].some((element) => {
        const rect = element.getBoundingClientRect()
        if (rect.width < innerWidth * 0.9 || rect.height < innerHeight * 0.9) {
          return false
        }
        const style = getComputedStyle(element)
        return (
          style.position === 'fixed' && style.pointerEvents !== 'none' && Number(style.zIndex) >= 40
        )
      })
    )
    // Status notices (e.g. a changed-display card) sit over the sidebar too and close on Escape.
    const notice = await page.evaluate(() =>
      [...document.querySelectorAll('[role="status"]')].some(
        (element) =>
          getComputedStyle(element).position === 'fixed' && element.getClientRects().length > 0
      )
    )
    const tipClosed = (await clearPathTo(page, null)).path === 'tip'
    if (!blocked && !notice && !tipClosed) {
      return
    }
    if (blocked || notice) {
      // A focused terminal swallows Escape, so it would never reach a notice's window listener.
      await page.evaluate(() => document.activeElement?.blur?.())
      await page.keyboard.press('Escape')
    }
    await sleep(200)
  }
}

// Up to max workspace cards whose centres a tip or notice doesn't cover: the click must land on the card itself.
function uncoveredCardPair(page, max = 6) {
  return page.evaluate((limit) => {
    const active = window.__store.getState().activeWorktreeId
    const ids = []
    for (const card of document.querySelectorAll('[data-worktree-id]')) {
      const id = card.getAttribute('data-worktree-id')
      const rect = card.getBoundingClientRect()
      if (id && id !== active && rect.height > 0 && rect.top >= 0 && rect.bottom <= innerHeight) {
        const surface =
          card.querySelector('[data-worktree-title-inline-rename]') ??
          card.querySelector('[data-worktree-card-surface]')
        const box = surface?.getBoundingClientRect()
        const hit = box
          ? document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
          : null
        if (!ids.includes(id) && hit && surface.contains(hit)) {
          ids.push(id)
        }
      }
    }
    return ids.slice(0, limit)
  }, max)
}

// Why no pair was found: how many cards are on screen, and what sits over the first one's centre.
function cardBlocker(page) {
  return page.evaluate(() => {
    const surfaces = [
      ...document.querySelectorAll('[data-worktree-id] [data-worktree-card-surface]')
    ].filter((el) => {
      const r = el.getBoundingClientRect()
      return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight
    })
    const box = surfaces[0]?.getBoundingClientRect()
    const hit = box
      ? document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
      : null
    const over = hit
      ? `${hit.tagName.toLowerCase()}.${String(hit.className).split(' ')[0]}`
      : 'nothing'
    return `${surfaces.length} cards on screen, first covered by ${over}`
  })
}

/**
 * Switch clock: mousedown event on a workspace card -> 2nd animation frame after the target workspace
 * surface is visible (aria-hidden=false) with rendered tab-group content.
 */
async function switchWorkspaces({ page, windowMs }) {
  let cards = await uncoveredCardPair(page)
  if (cards.length < 2) {
    await dismissOverlays(page)
    cards = await uncoveredCardPair(page)
  }
  if (cards.length < 2) {
    const why = await cardBlocker(page)
    return { note: `no two clickable cards: ${why}`, undriven: `no two clickable cards (${why})` }
  }
  const cdp = await page.context().newCDPSession(page)
  const started = Date.now()
  const deadline = started + windowMs
  let switches = 0
  let missed = 0
  let firstError = null
  const samples = []
  try {
    while (Date.now() < deadline) {
      const active = await page.evaluate(() => window.__store.getState().activeWorktreeId)
      const id =
        cards.filter((c) => c !== active)[switches % Math.max(1, cards.length - 1)] ?? cards[0]
      let landed = false
      let spot = null
      for (let attempt = 0; attempt < 3; attempt += 1) {
        spot = await clearPathTo(page, id)
        if (spot.path === 'clear' && spot.x !== undefined) {
          break
        }
        if (spot.path === 'covered') {
          await page.evaluate(() => document.activeElement?.blur?.())
          await page.keyboard.press('Escape')
        }
        await sleep(100)
      }
      try {
        if (!spot || spot.path !== 'clear' || spot.x === undefined) {
          throw new Error(`card ${spot?.path === 'covered' ? 'covered' : 'not on screen'}`)
        }
        await armDomClock(page, {
          eventType: 'mousedown',
          predicate: surfaceVisiblePredicate(id),
          timeoutMs: 5_000
        })
        await dispatchClick(cdp, spot)
        const timing = await finishDomClock(page)
        if (!(await page.evaluate((t) => window.__store.getState().activeWorktreeId === t, id))) {
          throw new Error('surface shown but store not on the clicked workspace')
        }
        samples.push(timing.ms)
        landed = true
      } catch (error) {
        await cancelDomClock(page)
        firstError ??= String(error?.message ?? error)
          .split('\n')[0]
          .trim()
          .slice(0, 200)
      }
      if (!landed) {
        missed += 1
        const fresh = await uncoveredCardPair(page)
        cards = fresh.length >= 2 ? fresh : cards
      }
      switches += 1
      await sleep(Math.max(0, started + switches * SWITCH_INTERVAL_MS - Date.now()))
    }
  } finally {
    await cancelDomClock(page)
    await cdp.detach().catch(() => {})
  }
  const planned = Math.floor(windowMs / SWITCH_INTERVAL_MS)
  const stats = summarizeEchoLatencies(samples)
  return {
    note: `${samples.length} switches (p50/p95 ${String(stats.p50)}/${String(stats.p95)} ms)${firstError ? ` (first miss: ${firstError})` : ''}`,
    missed,
    switchMs: percentile(samples, 50),
    switchP95Ms: percentile(samples, 95),
    switchSamples: samples.map((value) => Math.round(value * 10) / 10),
    undriven:
      samples.length < planned * (1 - MAX_MISSED_SHARE)
        ? `${samples.length} of ${planned} planned switches landed`
        : null
  }
}

// Run by the runner before it resets the probes, so a window never counts its own setup.
export const SCENARIO_SETUP = {
  typing: ({ page }) => showTerminalWorkspace(page),
  switch: ({ page }) => dismissOverlays(page),
  'chat-open': ({ page, stub }) => setupChatOpen({ page, stub, dismissOverlays })
}

export const SCENARIOS = {
  idle: async ({ windowMs }) => {
    await sleep(windowMs)
    return { note: 'no input' }
  },
  typing: typeIntoComposer,
  streaming: streamAgentStatus,
  switch: switchWorkspaces,
  'chat-open': openChats,
  'combined-load': runCombinedLoad
}

/** Runs one measured window (standard or multi-segment combined-load) and records its metrics. */
export async function measureScenarioWindow(args) {
  const { name, app, page, userDataDir, windowMs, runDir, stub, renderer, storeMeasured } = args
  const { useWindowLoadChecks = false, resetMainProbe, snapshotMainProbe } = args
  let driven
  let elapsed
  let main
  let rendererSnapshot
  if (name === 'combined-load') {
    const outcome = await measureCombinedLoadWindow({
      app,
      page,
      windowMs,
      runDir,
      stub,
      renderer,
      useWindowLoadChecks,
      resetMainProbe,
      snapshotMainProbe
    })
    driven = outcome.undriven ? { ...outcome.driven, undriven: outcome.undriven } : outcome.driven
    elapsed = outcome.elapsedMs
    main = outcome.main
    rendererSnapshot = outcome.renderer
  } else {
    const setupState = await SCENARIO_SETUP[name]?.({ page, stub, runDir })
    await resetMainProbe(app)
    await renderer.reset()
    const started = Date.now()
    driven = await SCENARIOS[name]({
      page,
      userDataDir,
      windowMs,
      useWindowLoadChecks,
      stub,
      setupState
    })
    elapsed = Date.now() - started
    main = await snapshotMainProbe(app)
    rendererSnapshot = await renderer.snapshot()
    // After the snapshot, so a scenario's cleanup (e.g. typing's backspaces) is never measured or counted.
    await driven.cleanup?.()
  }
  const ptyWrites = main?.inByChannel?.['pty:write']?.n ?? 0
  const undriven =
    driven.undriven ??
    (ptyWrites < (driven.ptyWritesNeeded ?? 0)
      ? `${String(ptyWrites)} of ${String(driven.ptyWritesNeeded)} needed keys reached the terminal`
      : null)
  const rendererForMetrics = storeMeasured
    ? rendererSnapshot
    : rendererSnapshot && {
        ...rendererSnapshot,
        pubs: Number.NaN,
        noop: Number.NaN,
        wakeups: Number.NaN
      }
  return {
    driven: { ...driven, cleanup: undefined },
    undriven,
    elapsedMs: elapsed,
    metrics:
      main && rendererForMetrics && elapsed > 0
        ? windowMetrics(main, rendererForMetrics, elapsed, driven)
        : null,
    topOut: Object.entries(main?.outByChannel ?? {})
      .slice(0, 3)
      .map(([channel, row]) => `${channel} ${row.n} (${row.noop} no-op)`),
    topIn: Object.entries(main?.inByChannel ?? {})
      .slice(0, 3)
      .map(([channel, row]) => `${channel} ${row.n}`)
  }
}
