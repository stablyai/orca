// Combined-load fleet scenario: 25 streaming terminals + 25 streaming chats while typing into a focused
// terminal and a focused chat composer. Measures typing echo p99, renderer busy %, and frames > 50 ms.
import fs from 'node:fs'
import path from 'node:path'
import {
  installComposerEchoListener,
  installTerminalEchoListener,
  mergeMainSnapshots,
  mergeRendererSnapshots,
  percentile,
  showCleanChatComposer,
  showCleanTerminal,
  summarizeEchoLatencies,
  typeIntoFocusedComposer,
  typeIntoFocusedTerminal
} from './fleet-gate-combined-load-typing.mjs'
import { sampleAppMemoryUnderLoad } from './fleet-gate-orca-process-census.mjs'
import {
  countLaunches,
  createChatBurst,
  pointClaudeAtStub,
  waitForLaunches
} from './fleet-gate-launch-burst.mjs'

export { mergeMainSnapshots, mergeRendererSnapshots, percentile, summarizeEchoLatencies }

export const COMBINED_TERMINALS = 25
export const COMBINED_CHATS = 25

const TERMINAL_TITLE_INTERVAL_MS = 200
const MIN_TYPING_SAMPLES = 2
const STREAM_LOAD_PROMPT = 'fleet gate stream-load'
const STREAMER_MAX_MS = 600_000
const STREAM_START_BATCH = 5
const STREAM_MOUNT_SETTLE_MS = 120
const STREAM_SETTLE_MS = 1_500
const MIN_ACTIVE_TITLE_STREAMS = 20
const MIN_SIDE_EFFECT_PER_SEC = 40
// 25 streaming chats emit ~20 status transitions/s on agentSession.subscribeStatus once redundant tab frames are suppressed.
const MIN_CHAT_SUBSCRIPTION_PER_SEC = 10

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const shellQuote = (value) => `'${String(value).replaceAll("'", `'\\''`)}'`

/** Counts streaming chat status frames (falling back to subscription frames only for legacy snapshots). */
function countSubscriptionMessages(main) {
  if (typeof main?.chatStatusFrames === 'number') {
    return main.chatStatusFrames
  }
  let total = 0
  for (const [channel, bucket] of Object.entries(main?.outByChannel ?? {})) {
    if (channel.startsWith('runtime:subscription:')) {
      total += bucket?.n ?? 0
    }
  }
  return total
}

/** Validates combined-load workload, echo delivery, streaming progress, probes, and teardown. */
export function validateCombinedLoadRun({
  startedTerminals,
  activeTitleStreams,
  chatBurst,
  launchedChats,
  terminalResult,
  composerResult,
  segments,
  renderer,
  cleanupSummary
}) {
  const problems = []
  if (startedTerminals < COMBINED_TERMINALS) {
    problems.push(
      `only ${String(startedTerminals)} of ${String(COMBINED_TERMINALS)} streaming terminals started`
    )
  }
  const createdChats = chatBurst?.sessionIds?.length ?? 0
  const refusedChats = chatBurst?.refused?.length ?? 0
  if (
    (chatBurst?.requested ?? 0) < COMBINED_CHATS ||
    createdChats < COMBINED_CHATS ||
    refusedChats > 0 ||
    launchedChats < COMBINED_CHATS
  ) {
    problems.push(
      `streaming chat launch incomplete (created ${String(createdChats)}/${String(COMBINED_CHATS)}, launched ${String(launchedChats)}/${String(COMBINED_CHATS)}, refused ${String(refusedChats)})`
    )
  }
  if (activeTitleStreams < MIN_ACTIVE_TITLE_STREAMS) {
    problems.push(
      `only ${String(activeTitleStreams)} of ${String(COMBINED_TERMINALS)} streaming terminals reached renderer title consumers`
    )
  }
  for (const [label, res] of [
    ['terminal', terminalResult],
    ['composer', composerResult]
  ]) {
    if (res.error) {
      problems.push(`${String(label)}: ${String(res.error)}`)
    } else if ((res.stalled ?? 0) > 0) {
      problems.push(
        `${String(label)}: ${String(res.stalled)} of ${String(res.sent ?? res.stalled)} keystroke(s) timed out without echoing (${String(res.echoed ?? 0)} echoed)`
      )
    } else if ((res.echoed ?? 0) < MIN_TYPING_SAMPLES) {
      problems.push(
        `${String(label)}: only ${String(res.echoed ?? 0)} of ${String(MIN_TYPING_SAMPLES)} echoed keys`
      )
    } else if ((res.samples?.length ?? 0) < MIN_TYPING_SAMPLES) {
      problems.push(
        `${String(label)}: only ${String(res.samples?.length ?? 0)} of ${String(MIN_TYPING_SAMPLES)} typing samples`
      )
    }
  }
  for (const seg of segments) {
    const secs = seg.elapsedMs > 0 ? seg.elapsedMs / 1_000 : 0
    const sideEffects =
      typeof seg.renderer?.ptySideEffects === 'number' &&
      seg.renderer?.ptySideEffectCounted !== false
        ? seg.renderer.ptySideEffects
        : (seg.main?.outByChannel?.['pty:sideEffect']?.n ?? 0)
    const sideEffectRate = secs > 0 ? sideEffects / secs : 0
    if (sideEffectRate < MIN_SIDE_EFFECT_PER_SEC) {
      problems.push(
        `${String(seg.name)}: streaming terminal side-effects dropped (${String(Math.round(sideEffectRate))}/s < ${String(MIN_SIDE_EFFECT_PER_SEC)}/s)`
      )
    }
    const chatFrames =
      typeof seg.renderer?.chatStatusFrames === 'number' &&
      seg.renderer?.chatStatusCounted !== false
        ? seg.renderer.chatStatusFrames
        : countSubscriptionMessages(seg.main)
    const chatRate = secs > 0 ? chatFrames / secs : 0
    if (chatRate < MIN_CHAT_SUBSCRIPTION_PER_SEC) {
      problems.push(
        `${String(seg.name)}: streaming chat updates dropped (${String(Math.round(chatRate))}/s < ${String(MIN_CHAT_SUBSCRIPTION_PER_SEC)}/s)`
      )
    }
  }
  if (!renderer || renderer.taskDurationSec === null) {
    problems.push('renderer TaskDuration unavailable')
  }
  if (!renderer || renderer.frameCount === 0) {
    problems.push('no animation frames observed (display not painting)')
  }
  if ((cleanupSummary?.failedSleeps ?? 0) > 0) {
    problems.push(
      `failed to stop ${String(cleanupSummary.failedSleeps)} streaming chat workspace(s) during cleanup`
    )
  }
  return problems
}

/** Writes the self-stopping terminal workload script: 5 OSC working titles/s + ANSI output lines. */
function writeTerminalStreamerScript(dir) {
  fs.mkdirSync(dir, { recursive: true })
  const scriptPath = path.join(dir, 'terminal-streamer.cjs')
  const startFile = path.join(dir, 'terminal-streamer.start')
  const stopFile = path.join(dir, 'terminal-streamer.stop')
  fs.rmSync(startFile, { force: true })
  fs.rmSync(stopFile, { force: true })
  const source = [
    "const fs = require('node:fs')",
    'const workerId = Number(process.argv[2] ?? 1)',
    'const startFile = process.argv[3]',
    'const stopFile = process.argv[4]',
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
    '  if (startFile && !fs.existsSync(startFile)) { return }',
    '  step += 1',
    '  const glyph = spinners[(step + workerId) % spinners.length]',
    '  const title = `${glyph} Claude Code — task ${String(workerId).padStart(2, "0")} step ${String(step)}`',
    '  const line = `\\x1b[36m[agent-${String(workerId).padStart(2, "0")} step ${String(step).padStart(4, "0")}]\\x1b[0m streaming build output chunk\\r\\n`',
    '  process.stdout.write(`\\x1b]0;${title}\\x07${line}`)',
    '}',
    'setTimeout(() => { emit(); timer = setInterval(emit, intervalMs) }, (workerId * 6) % intervalMs)'
  ].join('\n')
  fs.writeFileSync(scriptPath, `${source}\n`)
  return { scriptPath, startFile, stopFile }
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

async function startStreamingTerminals(page, worktrees, scriptPath, startFile, stopFile) {
  const terminals = []
  const errors = []
  for (let start = 0; start < worktrees.length; start += STREAM_START_BATCH) {
    const batch = worktrees.slice(start, start + STREAM_START_BATCH)
    const replies = await page.evaluate(
      async ({ targets, commandPrefix, startPath, stopPath, baseIndex }) =>
        Promise.all(
          targets.map(async (worktree, offset) => {
            const workerId = baseIndex + offset + 1
            const command = `${commandPrefix} ${String(workerId)} ${startPath} ${stopPath}`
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
            const tabId = reply.result?.terminal?.tabId ?? null
            return reply.ok && handle
              ? { worktreeId: worktree.id, handle, tabId }
              : { error: JSON.stringify(reply.error ?? reply.result ?? reply).slice(0, 160) }
          })
        ),
      {
        targets: batch,
        commandPrefix: `exec ${shellQuote(process.execPath)} ${shellQuote(scriptPath)}`,
        startPath: shellQuote(startFile),
        stopPath: shellQuote(stopFile),
        baseIndex: start
      }
    )
    for (const reply of replies) {
      if (reply.handle) {
        terminals.push(reply)
      } else if (reply.error) {
        errors.push(reply.error)
      }
    }
  }
  return {
    requested: worktrees.length,
    created: terminals.length,
    terminals,
    handles: terminals.map((item) => item.handle),
    errors
  }
}

/**
 * Visits each streaming terminal workspace briefly so the renderer mounts and attaches a live
 * or parked-watched side-effect consumer for every PTY (background-only tabs stay unconsumed).
 */
async function attachStreamingTerminalWatchers(page, terminals) {
  for (const terminal of terminals) {
    await page.evaluate(
      ({ worktreeId, tabId }) => {
        const state = window.__store.getState()
        if (state.activeView !== 'terminal') {
          state.setActiveView('terminal')
        }
        if (state.activeWorktreeId !== worktreeId) {
          state.setActiveWorktree(worktreeId)
        }
        if (tabId) {
          window.__store.getState().setActiveTab?.(tabId)
          window.__store.getState().setActiveTabType?.('terminal', worktreeId)
        }
      },
      { worktreeId: terminal.worktreeId, tabId: terminal.tabId }
    )
    await sleep(STREAM_MOUNT_SETTLE_MS)
  }
}

async function countActiveTitleStreams(page, terminals) {
  return page.evaluate((entries) => {
    const state = window.__store.getState()
    let active = 0
    for (const { worktreeId, tabId } of entries) {
      const paneTitles = tabId ? Object.values(state.runtimePaneTitlesByTabId?.[tabId] ?? {}) : []
      const tabTitle = (state.tabsByWorktree?.[worktreeId] ?? []).find(
        (tab) => tab.id === tabId
      )?.title
      const all = [...paneTitles, tabTitle].filter((value) => typeof value === 'string')
      if (all.some((title) => title.includes('Claude Code') || title.includes('step '))) {
        active += 1
      }
    }
    return active
  }, terminals)
}

/** Runs one measured segment with main + renderer probes reset before and snapshotted after. */
export async function measureCombinedLoadWindow({
  app,
  page,
  windowMs,
  runDir,
  stub,
  renderer,
  resetMainProbe,
  snapshotMainProbe
}) {
  const previousThrottling = await app
    .evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      if (!win || win.isDestroyed()) {
        return null
      }
      const prev = win.webContents.getBackgroundThrottling()
      win.webContents.setBackgroundThrottling(false)
      return prev
    })
    .catch(() => null)
  const measureSegment = async (probeOptions, fn) => {
    await resetMainProbe(app)
    await renderer.reset(probeOptions)
    const started = Date.now()
    const value = await fn()
    const segmentElapsedMs = Date.now() - started
    const segmentMain = await snapshotMainProbe(app)
    const segmentRenderer = await renderer.snapshot()
    return {
      value,
      elapsedMs: segmentElapsedMs,
      main: segmentMain,
      renderer: segmentRenderer
    }
  }
  try {
    return await runCombinedLoad({
      page,
      windowMs,
      runDir,
      stub,
      measureSegment,
      startChatStatus: () => renderer.startChatStatus?.(),
      stopChatStatus: () => renderer.stopChatStatus?.(),
      sampleMemory: () => sampleAppMemoryUnderLoad(app)
    })
  } finally {
    if (typeof previousThrottling === 'boolean') {
      await app
        .evaluate(({ BrowserWindow }, prev) => {
          const win = BrowserWindow.getAllWindows()[0]
          if (win && !win.isDestroyed()) {
            win.webContents.setBackgroundThrottling(prev)
          }
        }, previousThrottling)
        .catch(() => {})
    }
  }
}

/**
 * Runs the combined-load scenario across two measured segments (focused terminal + focused chat composer)
 * while 25 terminals and 25 native chats stream continuously in the background.
 */
export async function runCombinedLoad({
  page,
  windowMs,
  runDir,
  stub,
  measureSegment,
  startChatStatus = null,
  stopChatStatus = null,
  sampleMemory = null
}) {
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
  let cleanedUp = false
  const cleanup = async () => {
    if (cleanedUp) {
      return null
    }
    cleanedUp = true
    await stopChatStatus?.()
    fs.writeFileSync(streamer.stopFile, 'stop\n')
    const workspaceIds = chatWorktrees.map((worktree) => worktree.id)
    const summary = await page
      .evaluate(
        async ({ handles, ids }) => {
          await Promise.allSettled(
            handles.map((handle) =>
              window.api.runtime.call({ method: 'terminal.close', params: { terminal: handle } })
            )
          )
          const sleepReplies = await Promise.allSettled(
            ids.map((workspaceId) =>
              window.api.runtime.call({
                method: 'agentSession.sleepWorkspace',
                params: { workspaceId }
              })
            )
          )
          let failedSleeps = 0
          let stoppedSessions = 0
          for (const settled of sleepReplies) {
            if (settled.status !== 'fulfilled' || !settled.value?.ok) {
              failedSleeps += 1
              continue
            }
            const result = settled.value.result ?? {}
            stoppedSessions += Array.isArray(result.stoppedSessionIds)
              ? result.stoppedSessionIds.length
              : 0
            if (Array.isArray(result.failures) && result.failures.length > 0) {
              failedSleeps += 1
            }
          }
          return { failedSleeps, stoppedSessions }
        },
        { handles: terminalHandles, ids: workspaceIds }
      )
      .catch(() => ({ failedSleeps: workspaceIds.length, stoppedSessions: 0 }))
    await sleep(1_000)
    return summary
  }

  try {
    const startedTerminals = await startStreamingTerminals(
      page,
      terminalWorktrees,
      streamer.scriptPath,
      streamer.startFile,
      streamer.stopFile
    )
    terminalHandles = startedTerminals.handles
    // Mount and attach all 25 terminal watchers before releasing the title storm, so slow builds
    // don't stall setup before the measured typing windows even begin.
    await attachStreamingTerminalWatchers(page, startedTerminals.terminals)

    const launchesBefore = countLaunches(stub.launchLog)
    const chatBurst = await createChatBurst(page, COMBINED_CHATS, chatOffset, STREAM_LOAD_PROMPT)
    const launchedChats =
      (await waitForLaunches(stub.launchLog, launchesBefore + chatBurst.sessionIds.length)) -
      launchesBefore
    await startChatStatus?.()
    const halfMs = Math.max(5_000, Math.floor(windowMs / 2))
    const segments = []
    const mainSnapshots = []
    const rendererSnapshots = []
    let totalElapsedMs = 0

    // Pause the title storm while switching/warming each surface so even a saturated build sets up cleanly.
    const startStorm = () => fs.writeFileSync(streamer.startFile, 'start\n')
    const pauseStorm = () => fs.rmSync(streamer.startFile, { force: true })
    const runStormSegment = async (name, fn) => {
      const seg = await measureSegment({ trackFrames: true }, async () => {
        startStorm()
        try {
          await sleep(STREAM_SETTLE_MS)
          return await fn()
        } finally {
          pauseStorm()
        }
      })
      segments.push({ name, main: seg.main, renderer: seg.renderer, elapsedMs: seg.elapsedMs })
      mainSnapshots.push(seg.main)
      rendererSnapshots.push(seg.renderer)
      totalElapsedMs += seg.elapsedMs
      return seg.value
    }

    let terminalResult = {
      samples: [],
      sent: 0,
      echoed: 0,
      stalled: 0,
      error: 'terminal not shown'
    }
    const cleanTerminal = await showCleanTerminal(page, focusedTerminalWorktree.id)
    if (cleanTerminal) {
      const armed = await installTerminalEchoListener(page, cleanTerminal.ptyId)
      if (!armed) {
        terminalResult.error = 'focused terminal lost keyboard focus'
      } else {
        terminalResult = await runStormSegment('terminal', () =>
          typeIntoFocusedTerminal({ page, windowMs: halfMs })
        )
        await sleep(500)
        await page.keyboard.press('Control+c').catch(() => {})
      }
    }

    const activeTitleStreams = await countActiveTitleStreams(page, startedTerminals.terminals)
    console.log(
      `[fleet-gate] combined-load setup: ${String(startedTerminals.created)} terminals (${String(activeTitleStreams)} watched), ${String(launchedChats)} chats`
    )

    let composerResult = {
      samples: [],
      sent: 0,
      echoed: 0,
      stalled: 0,
      error: 'composer not shown'
    }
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
      const initialLen = await installComposerEchoListener(page)
      if (initialLen === null) {
        composerResult.error = 'focused chat composer lost keyboard focus'
      } else {
        composerResult = await runStormSegment('composer', () =>
          typeIntoFocusedComposer({ page, initialLen, windowMs: halfMs })
        )
        await sleep(500)
        const selectAll = process.platform === 'darwin' ? 'Meta+a' : 'Control+a'
        await page.keyboard.press(selectAll).catch(() => {})
        await page.keyboard.press('Backspace').catch(() => {})
      }
    }

    let appMemory = null
    if (sampleMemory) {
      // Sample all-process PSS and RSS on Linux while both terminal and chat load are still running.
      startStorm()
      try {
        appMemory = await sampleMemory()
      } finally {
        pauseStorm()
      }
    }
    const cleanupSummary = await cleanup()
    const terminalStats = summarizeEchoLatencies(terminalResult.samples)
    const composerStats = summarizeEchoLatencies(composerResult.samples)
    const main = mergeMainSnapshots(mainSnapshots)
    const renderer = mergeRendererSnapshots(rendererSnapshots)
    const problems = validateCombinedLoadRun({
      startedTerminals: startedTerminals.created,
      activeTitleStreams,
      chatBurst,
      launchedChats,
      terminalResult,
      composerResult,
      segments,
      renderer,
      cleanupSummary
    })

    const maxStat = (key) =>
      Number.isFinite(terminalStats[key]) && Number.isFinite(composerStats[key])
        ? Math.round(Math.max(terminalStats[key], composerStats[key]) * 10) / 10
        : Number.NaN
    const [typingEchoP50Ms, typingEchoP95Ms, typingEchoP99Ms] = ['p50', 'p95', 'p99'].map(maxStat)
    const rate = (count) =>
      totalElapsedMs > 0 && typeof count === 'number'
        ? Math.round(count / (totalElapsedMs / 1_000))
        : null
    const sideEffectPerSec = rate(renderer?.ptySideEffects)
    const chatStatusPerSec = rate(renderer?.chatStatusFrames)
    const memNote = appMemory
      ? `; PSS ${String(appMemory.pssMb)} MB (RSS ${String(appMemory.rssMb ?? '—')} MB, ${String(appMemory.processes)} procs)`
      : ''
    const withCounts = (stats, res) => ({
      ...stats,
      sent: res.sent,
      echoed: res.echoed,
      stalled: res.stalled
    })

    return {
      driven: {
        note: `${String(startedTerminals.created)} terminals (${String(activeTitleStreams)} watched, ${String(sideEffectPerSec ?? '—')} side-effect/s) + ${String(launchedChats)} chats (${String(chatStatusPerSec ?? '—')} status/s); terminal p50/p95/p99 ${String(terminalStats.p50)}/${String(terminalStats.p95)}/${String(terminalStats.p99)} ms (${String(terminalResult.echoed)}/${String(terminalResult.sent)} echoed), composer p50/p95/p99 ${String(composerStats.p50)}/${String(composerStats.p95)}/${String(composerStats.p99)} ms (${String(composerResult.echoed)}/${String(composerResult.sent)} echoed)${memNote}`,
        streamingTerminals: startedTerminals.created,
        activeTitleStreams,
        streamingChats: launchedChats,
        sideEffectPerSec,
        chatStatusPerSec,
        appMemory,
        terminal: withCounts(terminalStats, terminalResult),
        composer: withCounts(composerStats, composerResult),
        typingEchoP50Ms,
        typingEchoP95Ms,
        typingEchoP99Ms
      },
      undriven: problems.length > 0 ? problems.join('; ') : null,
      elapsedMs: totalElapsedMs,
      main,
      renderer: renderer && {
        ...renderer,
        typingEchoP50Ms,
        typingEchoP95Ms,
        typingEchoP99Ms,
        appPssMb: appMemory?.pssMb ?? Number.NaN,
        appRssMb: appMemory?.rssMb ?? Number.NaN
      }
    }
  } finally {
    await cleanup()
  }
}
