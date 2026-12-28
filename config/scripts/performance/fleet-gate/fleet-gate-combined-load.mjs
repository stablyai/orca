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
  COMBINED_CHATS,
  COMBINED_TERMINALS,
  resolveTerminalPtyIds,
  startStaggeredChatBurst,
  validateCombinedLoadRun
} from './fleet-gate-combined-load-proof.mjs'
import {
  countLaunches,
  createChatBurst,
  pointClaudeAtStub,
  waitForLaunches
} from './fleet-gate-launch-burst.mjs'

export {
  COMBINED_CHATS,
  COMBINED_TERMINALS,
  mergeMainSnapshots,
  mergeRendererSnapshots,
  percentile,
  summarizeEchoLatencies,
  validateCombinedLoadRun
}

const TERMINAL_TITLE_INTERVAL_MS = 200
const STREAM_LOAD_PROMPT = 'fleet gate stream-load'
const STREAMER_MAX_MS = 600_000
const STREAM_START_BATCH = 5
const STREAM_MOUNT_SETTLE_MS = 120
const STREAM_SETTLE_MS = 1_500
const MEMORY_LOAD_PROOF_MS = 2_000

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const shellQuote = (value) => `'${String(value).replaceAll("'", `'\\''`)}'`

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
            const ptyId = reply.result?.terminal?.ptyId ?? null
            return reply.ok && handle
              ? { worktreeId: worktree.id, handle, tabId, ptyId }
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
async function attachStreamingTerminalWatchers(page, terminals, collectPtyIds = false) {
  const ptyIds = []
  const remember = (id) => {
    if (typeof id === 'string' && id.length > 0 && !ptyIds.includes(id)) {
      ptyIds.push(id)
    }
  }
  for (const terminal of terminals) {
    if (collectPtyIds) {
      remember(terminal.ptyId)
    }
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
    if (collectPtyIds && !terminal.ptyId && terminal.tabId) {
      const seen = await page.evaluate(
        ({ worktreeId, tabId }) => {
          const state = window.__store.getState()
          const layout = state.terminalLayoutsByTabId?.[tabId]
          const leafId = layout?.activeLeafId
          const tabPtys = state.ptyIdsByTabId?.[tabId]
          const tab = (state.tabsByWorktree?.[worktreeId] ?? []).find((entry) => entry.id === tabId)
          return (
            (leafId ? layout?.ptyIdsByLeafId?.[leafId] : null) ??
            Object.values(layout?.ptyIdsByLeafId ?? {})[0] ??
            (Array.isArray(tabPtys) ? tabPtys[0] : null) ??
            tab?.ptyId ??
            null
          )
        },
        { worktreeId: terminal.worktreeId, tabId: terminal.tabId }
      )
      remember(seen)
    }
  }
  return ptyIds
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
  useWindowLoadChecks = false,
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
      useWindowLoadChecks,
      ...(useWindowLoadChecks
        ? {
            startLoadProof: (targets) => renderer.startLoadProof(targets),
            resetLoadProof: () => renderer.resetLoadProof(),
            snapshotLoadProof: (parts) => renderer.snapshotLoadProof(parts),
            stopLoadProof: () => renderer.stopLoadProof(),
            sampleMemory: process.platform === 'linux' ? () => sampleAppMemoryUnderLoad(app) : null
          }
        : {})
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
  useWindowLoadChecks = false,
  startLoadProof = null,
  resetLoadProof = null,
  snapshotLoadProof = null,
  stopLoadProof = null,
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
    await stopLoadProof?.()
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
    const attachedPtyIds = await attachStreamingTerminalWatchers(
      page,
      startedTerminals.terminals,
      useWindowLoadChecks
    )
    const terminalPtyIds = useWindowLoadChecks
      ? await resolveTerminalPtyIds(page, startedTerminals.terminals, attachedPtyIds)
      : []

    const launchesBefore = countLaunches(stub.launchLog)
    const chatBurst = useWindowLoadChecks
      ? await startStaggeredChatBurst(page, COMBINED_CHATS, chatOffset, STREAM_LOAD_PROMPT)
      : await createChatBurst(page, COMBINED_CHATS, chatOffset, STREAM_LOAD_PROMPT)
    const launchedChats =
      (await waitForLaunches(stub.launchLog, launchesBefore + chatBurst.sessionIds.length)) -
      launchesBefore
    if (useWindowLoadChecks) {
      await startLoadProof?.({ terminalPtyIds, chatSessionIds: chatBurst.sessionIds })
    }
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
    let memoryLoadProof = null
    if (sampleMemory) {
      // Confirm resumed terminal and started-chat traffic before the first sample and after the last.
      startStorm()
      try {
        await sleep(STREAM_SETTLE_MS)
        await resetLoadProof?.()
        await sleep(MEMORY_LOAD_PROOF_MS)
        const before = await snapshotLoadProof?.(1)
        appMemory = await sampleMemory()
        await resetLoadProof?.()
        await sleep(MEMORY_LOAD_PROOF_MS)
        const after = await snapshotLoadProof?.(1)
        memoryLoadProof = { before, after }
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
      resolvedTerminalPtyIds: terminalPtyIds.length,
      activeTitleStreams,
      chatBurst,
      launchedChats,
      terminalResult,
      composerResult,
      segments,
      memoryLoadProof,
      expectMemory: Boolean(sampleMemory),
      appMemory,
      useWindowLoadChecks,
      renderer,
      cleanupSummary
    })

    const maxStat = (key, p) => {
      if (useWindowLoadChecks) {
        const t = percentile(terminalResult.samples, p)
        const c = percentile(composerResult.samples, p)
        return Number.isFinite(t) && Number.isFinite(c) ? Math.max(t, c) : Number.NaN
      }
      return Number.isFinite(terminalStats[key]) && Number.isFinite(composerStats[key])
        ? Math.round(Math.max(terminalStats[key], composerStats[key]) * 10) / 10
        : Number.NaN
    }
    const typingEchoP50Ms = maxStat('p50', 50)
    const typingEchoP95Ms = maxStat('p95', 95)
    const typingEchoP99Ms = maxStat('p99', 99)
    const rate = (count) =>
      totalElapsedMs > 0 && typeof count === 'number'
        ? Math.round(count / (totalElapsedMs / 1_000))
        : null
    const sideEffectPerSec = useWindowLoadChecks ? rate(renderer?.ptySideEffects) : null
    const chatStatusPerSec = useWindowLoadChecks ? rate(renderer?.chatStatusFrames) : null
    const memNote = appMemory
      ? `; PSS ${String(Math.round(appMemory.pssMb))} MB (RSS ${typeof appMemory.rssMb === 'number' ? String(Math.round(appMemory.rssMb)) : '—'} MB, ${String(appMemory.processes)} procs)`
      : ''
    const withCounts = (stats, res) => ({
      ...stats,
      sent: res.sent,
      echoed: res.echoed,
      stalled: res.stalled
    })
    const ratesNote = useWindowLoadChecks
      ? `, ${String(sideEffectPerSec ?? '—')} side-effect/s`
      : ''
    const chatsNote = useWindowLoadChecks ? ` (${String(chatStatusPerSec ?? '—')} status/s)` : ''

    return {
      driven: {
        note: `${String(startedTerminals.created)} terminals (${String(activeTitleStreams)} watched${ratesNote}) + ${String(launchedChats)} chats${chatsNote}; terminal p50/p95/p99 ${String(terminalStats.p50)}/${String(terminalStats.p95)}/${String(terminalStats.p99)} ms (${String(terminalResult.echoed)}/${String(terminalResult.sent)} echoed), composer p50/p95/p99 ${String(composerStats.p50)}/${String(composerStats.p95)}/${String(composerStats.p99)} ms (${String(composerResult.echoed)}/${String(composerResult.sent)} echoed)${memNote}`,
        streamingTerminals: startedTerminals.created,
        activeTitleStreams,
        streamingChats: launchedChats,
        ...(useWindowLoadChecks
          ? { sideEffectPerSec, chatStatusPerSec, memoryLoadProof, appMemory }
          : {}),
        terminal: withCounts(terminalStats, terminalResult),
        composer: withCounts(composerStats, composerResult),
        ...(useWindowLoadChecks ? { typingEchoP50Ms, typingEchoP95Ms } : {}),
        typingEchoP99Ms
      },
      undriven: problems.length > 0 ? problems.join('; ') : null,
      elapsedMs: totalElapsedMs,
      main,
      renderer: renderer && {
        ...renderer,
        ...(useWindowLoadChecks
          ? {
              typingEchoP50Ms,
              typingEchoP95Ms,
              appPssMb: appMemory?.pssMb ?? Number.NaN,
              appRssMb: appMemory?.rssMb ?? Number.NaN
            }
          : {}),
        typingEchoP99Ms
      }
    }
  } finally {
    await cleanup()
  }
}
