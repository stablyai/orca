// Combined-load fleet scenario: 25 streaming terminals + 25 streaming chats while typing into a focused
// terminal and a focused chat composer. Measures typing echo p99, renderer busy %, and frames > 50 ms.
import fs from 'node:fs'
import path from 'node:path'
import {
  countLaunches,
  createChatBurst,
  pointClaudeAtStub,
  waitForLaunches
} from './fleet-gate-launch-burst.mjs'

export const COMBINED_TERMINALS = 25
export const COMBINED_CHATS = 25

const TERMINAL_TITLE_INTERVAL_MS = 150
const TYPING_CHARS_PER_SECOND = 10
const ECHO_TIMEOUT_MS = 15_000
const MIN_ECHO_SAMPLES = 5
const MAX_TIMEOUT_SHARE = 0.2
const STREAM_LOAD_PROMPT = 'fleet gate stream-load'
const STREAMER_MAX_MS = 180_000
const STREAM_START_BATCH = 5
const STREAM_SETTLE_MS = 2_000
const SURFACE_SETTLE_MS = 1_000
const TYPED_ALPHABET = 'abcdefghijklmnopqrstuvwxyz'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const shellQuote = (value) => `'${String(value).replaceAll("'", `'\\''`)}'`

/** Nearest-rank percentile (e.g. p = 99 for p99); NaN for empty input. */
export function percentile(values, p) {
  const finite = values.filter(Number.isFinite).sort((a, b) => a - b)
  if (finite.length === 0) {
    return Number.NaN
  }
  const index = Math.min(finite.length - 1, Math.max(0, Math.ceil((p / 100) * finite.length) - 1))
  return finite[index]
}

export function summarizeEchoLatencies(samples) {
  const finite = samples.filter(Number.isFinite)
  const round1 = (value) => (Number.isFinite(value) ? Math.round(value * 10) / 10 : Number.NaN)
  return {
    count: finite.length,
    p50: round1(percentile(finite, 50)),
    p95: round1(percentile(finite, 95)),
    p99: round1(percentile(finite, 99)),
    max: finite.length > 0 ? round1(Math.max(...finite)) : Number.NaN
  }
}

function mergeChannelMaps(maps) {
  const merged = new Map()
  for (const record of maps) {
    for (const [channel, row] of Object.entries(record ?? {})) {
      const existing = merged.get(channel) ?? { n: 0, bytes: 0, noop: 0 }
      existing.n += row.n ?? 0
      existing.bytes += row.bytes ?? 0
      existing.noop += row.noop ?? 0
      merged.set(channel, existing)
    }
  }
  return Object.fromEntries([...merged.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 25))
}

/** Combine main-probe snapshots from back-to-back measured segments of one scenario. */
export function mergeMainSnapshots(snapshots) {
  if (snapshots.length === 0) {
    return null
  }
  const sum = (read) => snapshots.reduce((total, item) => total + (read(item) ?? 0), 0)
  return {
    invokeCounted: snapshots.every((item) => item.invokeCounted),
    out: {
      n: sum((item) => item.out?.n),
      bytes: sum((item) => item.out?.bytes),
      noop: sum((item) => item.out?.noop)
    },
    in: {
      n: sum((item) => item.in?.n),
      bytes: sum((item) => item.in?.bytes)
    },
    outByChannel: mergeChannelMaps(snapshots.map((item) => item.outByChannel)),
    inByChannel: mergeChannelMaps(snapshots.map((item) => item.inByChannel)),
    stalls100: sum((item) => item.stalls100),
    stalls500: sum((item) => item.stalls500),
    stallMaxMs: Math.max(...snapshots.map((item) => item.stallMaxMs ?? 0)),
    loopDelayP99Ms: Math.max(...snapshots.map((item) => item.loopDelayP99Ms ?? 0)),
    heapUsedMb: snapshots.at(-1).heapUsedMb
  }
}

/** Combine renderer-probe snapshots from back-to-back measured segments of one scenario. */
export function mergeRendererSnapshots(snapshots) {
  if (snapshots.length === 0) {
    return null
  }
  const sum = (read) => snapshots.reduce((total, item) => total + (read(item) ?? 0), 0)
  const taskDurations = snapshots.map((item) => item.taskDurationSec)
  const hasAllTaskDurations = taskDurations.every((value) => typeof value === 'number')
  return {
    pubs: sum((item) => item.pubs),
    wakeups: sum((item) => item.wakeups),
    noop: sum((item) => item.noop),
    longN: sum((item) => item.longN),
    longMs: sum((item) => item.longMs),
    longMax: Math.max(...snapshots.map((item) => item.longMax ?? 0)),
    framesOver50: sum((item) => item.framesOver50),
    frameCount: sum((item) => item.frameCount),
    taskDurationSec: hasAllTaskDurations
      ? taskDurations.reduce((total, value) => total + value, 0)
      : null,
    heapUsedMb: snapshots.at(-1).heapUsedMb
  }
}

/** Writes the self-stopping terminal workload script: ~6.7 OSC working titles/s + ANSI output lines. */
function writeTerminalStreamerScript(dir) {
  fs.mkdirSync(dir, { recursive: true })
  const scriptPath = path.join(dir, 'terminal-streamer.cjs')
  const stopFile = path.join(dir, 'terminal-streamer.stop')
  fs.rmSync(stopFile, { force: true })
  const source = [
    "const fs = require('node:fs')",
    'const workerId = Number(process.argv[2] ?? 1)',
    'const stopFile = process.argv[3]',
    "const spinners = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']",
    `const intervalMs = ${String(TERMINAL_TITLE_INTERVAL_MS)}`,
    `const maxMs = ${String(STREAMER_MAX_MS)}`,
    'const startedAt = Date.now()',
    'let step = 0',
    'let timer = null',
    'const stop = () => { if (timer) clearInterval(timer); process.exit(0) }',
    "process.on('SIGTERM', stop)",
    "process.on('SIGINT', stop)",
    'const emit = () => {',
    '  if ((stopFile && fs.existsSync(stopFile)) || Date.now() - startedAt >= maxMs) { stop(); return }',
    '  step += 1',
    '  const glyph = spinners[(step + workerId) % spinners.length]',
    '  const title = `${glyph} Claude Code — task ${String(workerId).padStart(2, "0")} step ${String(step)}`',
    '  const line = `\\x1b[36m[agent-${String(workerId).padStart(2, "0")} step ${String(step).padStart(4, "0")}]\\x1b[0m streaming build output chunk\\r\\n`',
    '  process.stdout.write(`\\x1b]0;${title}\\x07${line}`)',
    '}',
    'setTimeout(() => { emit(); timer = setInterval(emit, intervalMs) }, (workerId * 6) % intervalMs)'
  ].join('\n')
  fs.writeFileSync(scriptPath, `${source}\n`)
  return { scriptPath, stopFile }
}

async function listFleetWorktrees(page) {
  return page.evaluate(async () => {
    const list = await window.api.runtime.call({ method: 'worktree.list', params: { limit: 5000 } })
    return (list.result?.worktrees ?? [])
      .filter((worktree) => /\/wt\/wt-\d{4}$/.test(worktree.path))
      .sort((a, b) => (a.path < b.path ? -1 : 1))
      .map((worktree) => ({ id: worktree.id, path: worktree.path }))
  })
}

async function startStreamingTerminals(page, worktrees, scriptPath, stopFile) {
  const handles = []
  const errors = []
  for (let start = 0; start < worktrees.length; start += STREAM_START_BATCH) {
    const batch = worktrees.slice(start, start + STREAM_START_BATCH)
    const replies = await page.evaluate(
      async ({ targets, commandPrefix, stopPath, baseIndex }) =>
        Promise.all(
          targets.map(async (worktree, offset) => {
            const workerId = baseIndex + offset + 1
            const command = `${commandPrefix} ${String(workerId)} ${stopPath}`
            const reply = await window.api.runtime
              .call({
                method: 'terminal.create',
                params: {
                  worktree: `id:${worktree.id}`,
                  clientMutationId: crypto.randomUUID(),
                  command,
                  presentation: 'background'
                }
              })
              .catch((error) => ({ ok: false, error: String(error?.message ?? error) }))
            const handle = reply.result?.terminal?.handle ?? null
            return reply.ok && handle
              ? { handle }
              : { error: JSON.stringify(reply.error ?? reply.result ?? reply).slice(0, 160) }
          })
        ),
      {
        targets: batch,
        commandPrefix: `exec ${shellQuote(process.execPath)} ${shellQuote(scriptPath)}`,
        stopPath: shellQuote(stopFile),
        baseIndex: start
      }
    )
    for (const reply of replies) {
      if (reply.handle) {
        handles.push(reply.handle)
      } else if (reply.error) {
        errors.push(reply.error)
      }
    }
  }
  return { requested: worktrees.length, created: handles.length, handles, errors }
}

/** Shows a clean workspace's terminal tab and waits until xterm and its live PTY are ready. */
async function showCleanTerminal(page, worktreeId) {
  await page.evaluate((target) => {
    const state = window.__store.getState()
    if (state.activeView !== 'terminal') {
      state.setActiveView('terminal')
    }
    if (state.activeWorktreeId !== target) {
      state.setActiveWorktree(target)
    }
    const tabs = window.__store.getState().tabsByWorktree?.[target] ?? []
    if (tabs[0]) {
      window.__store.getState().setActiveTab?.(tabs[0].id)
      window.__store.getState().setActiveTabType?.('terminal', target)
    }
  }, worktreeId)

  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    const ready = await page.evaluate((target) => {
      const state = window.__store.getState()
      const tabs = state.tabsByWorktree?.[target] ?? []
      const activeId = state.activeTabIdByWorktree?.[target] ?? tabs[0]?.id
      const tab = tabs.find((entry) => entry.id === activeId) ?? tabs[0]
      const leafId = tab ? state.terminalLayoutsByTabId?.[tab.id]?.activeLeafId : null
      const ptyId =
        (tab && leafId ? state.ptyIdsByTabId?.[tab.id]?.[leafId] : null) ?? tab?.ptyId ?? null
      const textarea = [...document.querySelectorAll('.xterm-helper-textarea')].find(
        (element) => element.closest('.xterm')?.getClientRects().length
      )
      if (!ptyId || !textarea) {
        return null
      }
      textarea.setAttribute('data-fleet-gate-combined-terminal', '1')
      return { ptyId }
    }, worktreeId)
    if (ready) {
      await page.locator('[data-fleet-gate-combined-terminal="1"]').first().focus()
      await sleep(SURFACE_SETTLE_MS)
      // One unmeasured warmup keystroke verifies the shell prompt is booted and echoing.
      const waitWarmup = page.evaluate(
        ({ targetPtyId, timeoutMs }) =>
          new Promise((resolve) => {
            let done = false
            const finish = (ok) => {
              if (done) {
                return
              }
              done = true
              clearTimeout(timer)
              unsubscribe?.()
              resolve(ok)
            }
            const timer = setTimeout(() => finish(false), timeoutMs)
            const unsubscribe = window.api.pty.onData((payload) => {
              if (
                payload.id === targetPtyId &&
                typeof payload.data === 'string' &&
                payload.data.includes('x')
              ) {
                finish(true)
              }
            })
          }),
        { targetPtyId: ready.ptyId, timeoutMs: 5_000 }
      )
      await sleep(50)
      const [warmed] = await Promise.all([waitWarmup, page.keyboard.type('x')])
      if (warmed) {
        await page.keyboard.press('Backspace')
        await sleep(200)
      }
      return ready
    }
    await sleep(200)
  }
  return null
}

/** Types into the focused terminal, measuring keystroke-to-pty:data echo latency for each key. */
async function typeIntoFocusedTerminal({ page, ptyId, windowMs }) {
  const focused = await page.evaluate(() => {
    const active = document.activeElement
    return Boolean(active?.classList?.contains('xterm-helper-textarea') || active?.closest?.('.xterm'))
  })
  if (!focused) {
    return {
      samples: [],
      sent: 0,
      echoed: 0,
      timedOut: 0,
      error: 'focused terminal lost keyboard focus'
    }
  }
  await page.evaluate((targetPtyId) => {
    globalThis.__fleetGateTerminalEcho?.dispose?.()
    let pending = null
    const unsubscribe = window.api.pty.onData((payload) => {
      if (!pending || payload.id !== targetPtyId || typeof payload.data !== 'string') {
        return
      }
      if (payload.data.includes(pending.char)) {
        const resolve = pending.resolve
        clearTimeout(pending.timer)
        pending = null
        resolve(true)
      }
    })
    globalThis.__fleetGateTerminalEcho = {
      arm(char, timeoutMs) {
        if (pending) {
          clearTimeout(pending.timer)
          pending.resolve(false)
          pending = null
        }
        pending = { char, resolve: null, timer: null }
        const promise = new Promise((resolve) => {
          pending.resolve = resolve
          pending.timer = setTimeout(() => {
            if (pending?.resolve === resolve) {
              pending = null
              resolve(false)
            }
          }, timeoutMs)
        })
        globalThis.__fleetGateTerminalEcho.current = promise
      },
      wait() {
        return globalThis.__fleetGateTerminalEcho.current ?? Promise.resolve(false)
      },
      dispose() {
        if (pending) {
          clearTimeout(pending.timer)
          pending.resolve(false)
          pending = null
        }
        unsubscribe?.()
      }
    }
  }, ptyId)

  const samples = []
  let sent = 0
  let echoed = 0
  let timedOut = 0
  try {
    const started = Date.now()
    const deadline = started + windowMs
    while (Date.now() < deadline) {
      const char = TYPED_ALPHABET[sent % TYPED_ALPHABET.length]
      await page.evaluate(
        ({ expected, timeoutMs }) => globalThis.__fleetGateTerminalEcho.arm(expected, timeoutMs),
        { expected: char, timeoutMs: ECHO_TIMEOUT_MS }
      )
      const t0 = performance.now()
      const [ok] = await Promise.all([
        page.evaluate(() => globalThis.__fleetGateTerminalEcho.wait()),
        page.keyboard.type(char)
      ])
      const elapsed = performance.now() - t0
      sent += 1
      if (ok) {
        echoed += 1
        samples.push(elapsed)
      } else {
        timedOut += 1
      }
      await sleep(Math.max(0, started + (sent * 1_000) / TYPING_CHARS_PER_SECOND - Date.now()))
    }
  } finally {
    await page.evaluate(() => {
      globalThis.__fleetGateTerminalEcho?.dispose?.()
      delete globalThis.__fleetGateTerminalEcho
    })
  }
  return { samples, sent, echoed, timedOut, error: null }
}

/** Shows a clean workspace's native-chat tab and focuses its composer input. */
async function showCleanChatComposer(page, preferredWorktreeId, excludedIds) {
  const activated = await page.evaluate(
    ({ preferred, excluded }) => {
      const state = window.__store.getState()
      if (state.activeView !== 'terminal') {
        state.setActiveView('terminal')
      }
      const skip = new Set(excluded)
      const findTab = (worktreeId) =>
        (state.unifiedTabsByWorktree?.[worktreeId] ?? []).find(
          (candidate) => candidate.contentType === 'agent-session'
        )
      let target = preferred
      let tab = findTab(preferred)
      if (!tab) {
        for (const [worktreeId] of Object.entries(state.unifiedTabsByWorktree ?? {})) {
          if (skip.has(worktreeId)) {
            continue
          }
          const candidate = findTab(worktreeId)
          if (candidate) {
            target = worktreeId
            tab = candidate
            break
          }
        }
      }
      if (!tab) {
        return null
      }
      if (state.activeWorktreeId !== target) {
        state.setActiveWorktree(target)
      }
      window.__store.getState().activateTab(tab.id, { worktreeId: target })
      return { tabId: tab.id, worktreeId: target }
    },
    { preferred: preferredWorktreeId, excluded: excludedIds }
  )
  if (!activated) {
    return null
  }

  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    const found = await page.evaluate(() => {
      const scopes = [...document.querySelectorAll('[data-native-chat-composer-scope]')]
      for (const scope of scopes) {
        const input = scope.querySelector(
          'textarea, [contenteditable]:not([contenteditable="false"])'
        )
        if (!input) {
          continue
        }
        const rect = input.getBoundingClientRect()
        if (rect.width > 0 && rect.height > 0) {
          input.setAttribute('data-fleet-gate-combined-composer', '1')
          return true
        }
      }
      return false
    })
    if (found) {
      await page.locator('[data-fleet-gate-combined-composer="1"]').first().click()
      await sleep(SURFACE_SETTLE_MS)
      return activated
    }
    await sleep(200)
  }
  return null
}

/** Types into the focused chat composer, measuring keystroke-to-DOM-update latency for each key. */
async function typeIntoFocusedComposer({ page, windowMs }) {
  const focusCheck = await page.evaluate(() => {
    const input = document.querySelector('[data-fleet-gate-combined-composer="1"]')
    const active = document.activeElement
    if (!input || !active) {
      return false
    }
    return active === input || input.contains(active)
  })
  if (!focusCheck) {
    return {
      samples: [],
      sent: 0,
      echoed: 0,
      timedOut: 0,
      error: 'focused chat composer lost keyboard focus'
    }
  }
  await page.evaluate(() => {
    globalThis.__fleetGateComposerEcho?.dispose?.()
    const readLength = () => {
      const input =
        document.querySelector('[data-fleet-gate-combined-composer="1"]') ??
        document.activeElement?.closest?.('[contenteditable="true"], textarea')
      return (input?.value ?? input?.textContent ?? '').length
    }
    let pending = null
    const check = () => {
      if (!pending) {
        return
      }
      if (readLength() > pending.beforeLen) {
        const resolve = pending.resolve
        clearTimeout(pending.timer)
        pending = null
        resolve(true)
      }
    }
    const target = document.querySelector('[data-fleet-gate-combined-composer="1"]')
    const observer = new MutationObserver(check)
    if (target) {
      observer.observe(target, { subtree: true, characterData: true, childList: true })
      target.addEventListener('input', check, true)
    }
    globalThis.__fleetGateComposerEcho = {
      arm(timeoutMs) {
        if (pending) {
          clearTimeout(pending.timer)
          pending.resolve(false)
          pending = null
        }
        const beforeLen = readLength()
        pending = { beforeLen, resolve: null, timer: null }
        const promise = new Promise((resolve) => {
          pending.resolve = resolve
          pending.timer = setTimeout(() => {
            if (pending?.resolve === resolve) {
              pending = null
              resolve(false)
            }
          }, timeoutMs)
        })
        globalThis.__fleetGateComposerEcho.current = promise
      },
      wait() {
        return globalThis.__fleetGateComposerEcho.current ?? Promise.resolve(false)
      },
      dispose() {
        if (pending) {
          clearTimeout(pending.timer)
          pending.resolve(false)
          pending = null
        }
        observer.disconnect()
        target?.removeEventListener('input', check, true)
      }
    }
  })

  const samples = []
  let sent = 0
  let echoed = 0
  let timedOut = 0
  try {
    const started = Date.now()
    const deadline = started + windowMs
    while (Date.now() < deadline) {
      const char = TYPED_ALPHABET[sent % TYPED_ALPHABET.length]
      await page.evaluate(
        (timeoutMs) => globalThis.__fleetGateComposerEcho.arm(timeoutMs),
        ECHO_TIMEOUT_MS
      )
      const t0 = performance.now()
      const [ok] = await Promise.all([
        page.evaluate(() => globalThis.__fleetGateComposerEcho.wait()),
        page.keyboard.type(char)
      ])
      const elapsed = performance.now() - t0
      sent += 1
      if (ok) {
        echoed += 1
        samples.push(elapsed)
      } else {
        timedOut += 1
      }
      await sleep(Math.max(0, started + (sent * 1_000) / TYPING_CHARS_PER_SECOND - Date.now()))
    }
  } finally {
    await page.evaluate(() => {
      globalThis.__fleetGateComposerEcho?.dispose?.()
      delete globalThis.__fleetGateComposerEcho
    })
  }
  return { samples, sent, echoed, timedOut, error: null }
}

/**
 * Runs the combined-load scenario across two measured segments (focused terminal + focused chat composer)
 * while 25 terminals and 25 native chats stream continuously in the background.
 */
export async function runCombinedLoad({ page, windowMs, runDir, stub, measureSegment }) {
  if (!stub) {
    return {
      driven: { note: 'no claude stub configured' },
      undriven: 'combined-load requires the Claude stub',
      elapsedMs: 0,
      main: null,
      renderer: null
    }
  }
  const worktrees = await listFleetWorktrees(page)
  const neededWorktrees = COMBINED_TERMINALS + COMBINED_CHATS + 5
  if (worktrees.length < neededWorktrees) {
    return {
      driven: { note: `only ${String(worktrees.length)} fleet worktrees` },
      undriven: `only ${String(worktrees.length)} of ${String(neededWorktrees)} worktrees available`,
      elapsedMs: 0,
      main: null,
      renderer: null
    }
  }

  const terminalWorktrees = worktrees.slice(0, COMBINED_TERMINALS)
  const focusedTerminalWorktree = worktrees[COMBINED_TERMINALS]
  const focusedChatWorktree = worktrees[COMBINED_TERMINALS + 1]
  const chatOffset = COMBINED_TERMINALS + 5
  const chatWorktrees = worktrees.slice(chatOffset, chatOffset + COMBINED_CHATS)

  await pointClaudeAtStub(page, stub.command)
  await page.evaluate(() =>
    window.__store.getState().updateSettings({ nativeChatIdleStopMinutes: 0 })
  )

  const streamer = writeTerminalStreamerScript(path.join(runDir, 'combined-load'))
  let terminalHandles = []
  const problems = []

  try {
    const startedTerminals = await startStreamingTerminals(
      page,
      terminalWorktrees,
      streamer.scriptPath,
      streamer.stopFile
    )
    terminalHandles = startedTerminals.handles
    if (startedTerminals.created < COMBINED_TERMINALS) {
      problems.push(
        `only ${String(startedTerminals.created)} of ${String(COMBINED_TERMINALS)} streaming terminals started`
      )
    }

    const launchesBefore = countLaunches(stub.launchLog)
    const chatBurst = await createChatBurst(page, COMBINED_CHATS, chatOffset, STREAM_LOAD_PROMPT)
    const launchedChats =
      (await waitForLaunches(stub.launchLog, launchesBefore + chatBurst.sessionIds.length)) -
      launchesBefore
    if (chatBurst.requested < COMBINED_CHATS || launchedChats < COMBINED_CHATS) {
      problems.push(
        `only ${String(launchedChats)} of ${String(COMBINED_CHATS)} streaming chats started`
      )
    }
    await sleep(STREAM_SETTLE_MS)

    const halfMs = Math.max(5_000, Math.floor(windowMs / 2))
    const mainSnapshots = []
    const rendererSnapshots = []
    let totalElapsedMs = 0

    // Segment 1: typing in a focused terminal under 25-terminal + 25-chat streaming load.
    let terminalResult = { samples: [], sent: 0, echoed: 0, timedOut: 0, error: 'terminal not shown' }
    const cleanTerminal = await showCleanTerminal(page, focusedTerminalWorktree.id)
    if (cleanTerminal) {
      const seg = await measureSegment({ trackFrames: true }, () =>
        typeIntoFocusedTerminal({ page, ptyId: cleanTerminal.ptyId, windowMs: halfMs })
      )
      terminalResult = seg.value
      mainSnapshots.push(seg.main)
      rendererSnapshots.push(seg.renderer)
      totalElapsedMs += seg.elapsedMs
      await page.keyboard.press('Control+c').catch(() => {})
    }

    // Segment 2: typing in a focused chat composer under the same streaming load.
    let composerResult = { samples: [], sent: 0, echoed: 0, timedOut: 0, error: 'composer not shown' }
    const excludedComposerIds = [
      ...terminalWorktrees.map((w) => w.id),
      focusedTerminalWorktree.id,
      ...chatWorktrees.map((w) => w.id)
    ]
    const cleanComposer = await showCleanChatComposer(
      page,
      focusedChatWorktree.id,
      excludedComposerIds
    )
    if (cleanComposer) {
      const seg = await measureSegment({ trackFrames: true }, () =>
        typeIntoFocusedComposer({ page, windowMs: halfMs })
      )
      composerResult = seg.value
      mainSnapshots.push(seg.main)
      rendererSnapshots.push(seg.renderer)
      totalElapsedMs += seg.elapsedMs
      await page.keyboard.press('Control+a').catch(() => {})
      await page.keyboard.press('Backspace').catch(() => {})
    }

    const terminalStats = summarizeEchoLatencies(terminalResult.samples)
    const composerStats = summarizeEchoLatencies(composerResult.samples)
    for (const [label, res] of [
      ['terminal', terminalResult],
      ['composer', composerResult]
    ]) {
      if (res.error) {
        problems.push(`${label}: ${res.error}`)
      } else if (res.echoed < MIN_ECHO_SAMPLES) {
        problems.push(`${label}: only ${String(res.echoed)} of ${String(MIN_ECHO_SAMPLES)} echoed keys`)
      } else if (res.sent > 0 && res.timedOut / res.sent > MAX_TIMEOUT_SHARE) {
        problems.push(`${label}: ${String(res.timedOut)} of ${String(res.sent)} keys timed out`)
      }
    }

    const main = mergeMainSnapshots(mainSnapshots)
    const renderer = mergeRendererSnapshots(rendererSnapshots)
    if (!renderer || renderer.taskDurationSec === null) {
      problems.push('renderer TaskDuration unavailable')
    }
    if (!renderer || renderer.frameCount === 0) {
      problems.push('no animation frames observed (display not painting)')
    }

    const typingEchoP99Ms =
      Number.isFinite(terminalStats.p99) && Number.isFinite(composerStats.p99)
        ? Math.round(Math.max(terminalStats.p99, composerStats.p99) * 10) / 10
        : Number.NaN

    return {
      driven: {
        note: `${String(startedTerminals.created)} terminals + ${String(launchedChats)} chats streaming; terminal p99 ${String(terminalStats.p99)} ms (${String(terminalStats.count)} keys), composer p99 ${String(composerStats.p99)} ms (${String(composerStats.count)} keys)`,
        streamingTerminals: startedTerminals.created,
        streamingChats: launchedChats,
        terminal: terminalStats,
        composer: composerStats,
        typingEchoP99Ms
      },
      undriven: problems.length > 0 ? problems.join('; ') : null,
      elapsedMs: totalElapsedMs,
      main,
      renderer: renderer ? { ...renderer, typingEchoP99Ms } : null
    }
  } finally {
    fs.writeFileSync(streamer.stopFile, 'stop\n')
    await page
      .evaluate(
        async ({ handles, worktreeIds }) => {
          await Promise.allSettled(
            handles.map((handle) =>
              window.api.runtime.call({ method: 'terminal.close', params: { terminal: handle } })
            )
          )
          await Promise.allSettled(
            worktreeIds.map((worktreeId) =>
              window.api.runtime.call({
                method: 'agentSession.sleepWorkspace',
                params: { worktreeId }
              })
            )
          )
        },
        { handles: terminalHandles, worktreeIds: chatWorktrees.map((worktree) => worktree.id) }
      )
      .catch(() => {})
    await sleep(1_000)
  }
}
