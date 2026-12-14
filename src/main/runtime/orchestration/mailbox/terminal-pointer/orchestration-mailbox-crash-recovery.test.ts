import { settledWriteStub } from '../../../../providers/testing/settled-pty-write-stub'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createBoundRun,
  createRuntime,
  driveToLiveIdle,
  insertDirectRunMessage,
  pointerCount,
  PTY_ID,
  temporaryDirectories,
  TERMINAL_HANDLE
} from './orchestration-mailbox-notification-test-harness'
import { checkBoundMailbox } from './orchestration-mailbox-check.test-fixture'

import { OrchestrationDb } from '../../db/orchestration-db'
import { agentHookServer } from '../../../../agent-hooks/server/agent-hook-server'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import { MAILBOX_POINTER_ENTER_ATTEMPTED } from '../../db/messages/mailbox-pointer-enter-state'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => tmpdir()), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: vi.fn(() => null) }
}))

const CLAUDE_COMPOSER = '\x1b[?2031h\x1b[?2004h│ ❯  │\x1b[?25h'

async function reattachedIdleClaude() {
  vi.useFakeTimers()
  const db = new OrchestrationDb(':memory:')
  const harness = await createRuntime(db, { launchAgent: 'claude', foregroundProcess: 'claude' })
  const { runtime } = harness
  await runtime.listTerminals()
  // A restart reattached this idle process: its composer was drawn before Orca started, and its
  // status comes back from its last hook report.
  vi.spyOn(agentHookServer, 'readRestoredAgentStatus').mockResolvedValue({ state: 'done' })
  runtime.startReattachedOutputClock(PTY_ID)
  runtime.restoreReattachedAgentStatus(PTY_ID)
  await vi.advanceTimersByTimeAsync(0)
  await runtime.serializeMainTerminalBuffer(PTY_ID)
  return { db, ...harness }
}

describe('orchestration mailbox crash recovery', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    for (const directory of temporaryDirectories.splice(0)) {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('does not replay Enter when Enter was accepted before settlement', async () => {
    vi.useFakeTimers()
    const directory = mkdtempSync(join(tmpdir(), 'orca-mailbox-enter-crash-'))
    temporaryDirectories.push(directory)
    const dbPath = join(directory, 'orchestration.db')
    const firstDb = new OrchestrationDb(dbPath)
    const first = await createRuntime(firstDb)
    const run = createBoundRun(firstDb, 'Enter crash Run')
    const message = insertDirectRunMessage(firstDb, run.id, 'Visible before Enter crash')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime's write mock takes (ptyId, payload).
    const recordWrite = first.write as unknown as (id: string, payload: string) => unknown
    const write = vi.fn((ptyId: string, data: string) => {
      recordWrite(ptyId, data)
      if (data === '\r') {
        firstDb.close()
      }
      return true
    })
    first.runtime.setPtyController({
      write,
      writeWithSettlement: settledWriteStub(write),
      kill: vi.fn(),
      getForegroundProcess: async () => null
    })

    await driveToLiveIdle(first.runtime)
    await vi.advanceTimersByTimeAsync(500)
    expect(pointerCount(first.write)).toBe(1)
    expect(first.write.mock.calls.filter(([, payload]) => payload === '\r')).toHaveLength(1)

    const restartedDb = new OrchestrationDb(dbPath)
    expect(restartedDb.getMessageById(message.id)).toMatchObject({
      read: 0,
      delivered_at: null,
      pointer_enter_pending: MAILBOX_POINTER_ENTER_ATTEMPTED
    })
    const restarted = await createRuntime(restartedDb)
    await driveToLiveIdle(restarted.runtime)
    await vi.advanceTimersByTimeAsync(500)
    const checked = await checkBoundMailbox(restarted.runtime)

    expect(pointerCount(restarted.write)).toBe(0)
    expect(restarted.write.mock.calls.filter(([, payload]) => payload === '\r')).toHaveLength(0)
    expect(checked.messages).toEqual([expect.objectContaining({ id: message.id })])
    restartedDb.close()
  })

  it('asks again on the next recheck when no host was asked, then delivers on the paint', async () => {
    const { db, runtime, write, requestRepaint } = await reattachedIdleClaude()
    // A phone owned the grid (or the host could not be reached) at the first ask.
    requestRepaint.mockResolvedValueOnce(false)
    const run = createBoundRun(db, 'Reattached Run')
    const message = insertDirectRunMessage(db, run.id, 'After restart')

    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    expect(requestRepaint).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(requestRepaint).toHaveBeenCalledTimes(2)
    expect(pointerCount(write)).toBe(0)

    // The second ask reached the host: later rechecks ask nothing more.
    await vi.advanceTimersByTimeAsync(10_000)
    expect(requestRepaint).toHaveBeenCalledTimes(2)

    runtime.onPtyData(PTY_ID, CLAUDE_COMPOSER, 2)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(write)).toBe(1)
    expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
    db.close()
  })

  it('delivers parked mail to a reattached Antigravity pane waiting on active subagents (#54976)', async () => {
    vi.useFakeTimers()
    const db = new OrchestrationDb(':memory:')
    const harness = await createRuntime(db, {
      launchAgent: 'antigravity',
      foregroundProcess: 'agy'
    })
    const { runtime, write } = harness
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test write mock matches PtyController.write.
    const rawWrite = write as unknown as (ptyId: string, data: string) => boolean
    runtime.setPtyController({
      write: rawWrite,
      writeWithSettlement: settledWriteStub(rawWrite),
      kill: vi.fn(),
      getForegroundProcess: async () => 'agy',
      getSize: () => ({ cols: 120, rows: 40 }),
      requestRepaint: async () => true
    })
    await runtime.listTerminals()
    // Reattached agy pane whose last saved hook row had mainAgent done while subagents still ran.
    vi.spyOn(agentHookServer, 'readRestoredAgentStatus').mockResolvedValue({
      state: 'working',
      mainAgent: { state: 'done', stateStartedAt: Date.now() - 5_000 }
    })
    runtime.seedHeadlessTerminal(PTY_ID, '', { cols: 120, rows: 40 })
    runtime.startReattachedOutputClock(PTY_ID)
    runtime.restoreReattachedAgentStatus(PTY_ID)
    await vi.advanceTimersByTimeAsync(0)
    await runtime.serializeMainTerminalBuffer(PTY_ID)

    const run = createBoundRun(db, 'Reattached Agy Subagents Run')
    const message = insertDirectRunMessage(db, run.id, 'Status while subagents run')

    const rule = '─'.repeat(80)
    const busySubagentScreen = [
      '\x1b[2J\x1b[H',
      rule,
      '> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)',
      rule,
      '  ● Agent(self: Worker A) · Gemini 3.5 Flash Lite  Run sleep 30 · 4s',
      rule,
      'esc to cancel                                auto · Gemini 4 Neon · high · 1 subagent(s)'
    ].join('\r\n')
    runtime.onPtyData(PTY_ID, busySubagentScreen, 2)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(pointerCount(write)).toBe(0)

    const idleSubagentScreen = [
      '\x1b[2J\x1b[H',
      rule,
      '> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)',
      rule,
      '  ● Agent(self: Worker B) · Gemini 3.5 Flash Lite  Run sleep 30 · 4s',
      '  ● Agent(self: Worker A) · Gemini 3.5 Flash Lite  Sleep for 30 seconds · 5s',
      rule,
      '? for shortcuts                              auto · Gemini 4 Neon · high · 2 subagent(s)'
    ].join('\r\n')
    runtime.onPtyData(PTY_ID, idleSubagentScreen, 3)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(write)).toBe(1)
    expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
    db.close()
  })

  it('caches the identified foreground agent when restoreReattachedAgentStatus recognizes a non-launched pane', async () => {
    vi.useFakeTimers()
    const db = new OrchestrationDb(':memory:')
    const harness = await createRuntime(db, {
      launchAgent: null,
      foregroundProcess: 'agy',
      size: { cols: 120, rows: 40 }
    })
    const { runtime } = harness
    await runtime.listTerminals()
    // No saved hook row: restoreReattachedAgentStatus proves foreground='antigravity' via identifyForeground
    // and waits for a repaint via restoreFromReattachedReadyScreen without firing applyTrackedPtyTitle yet.
    vi.spyOn(agentHookServer, 'readRestoredAgentStatus').mockResolvedValue(null)
    vi.spyOn(
      runtime as unknown as { isRetainedFrameProven: () => Promise<boolean> },
      'isRetainedFrameProven'
    ).mockResolvedValue(false)
    runtime.seedHeadlessTerminal(PTY_ID, '', { cols: 120, rows: 40 })
    runtime.startReattachedOutputClock(PTY_ID)
    runtime.restoreReattachedAgentStatus(PTY_ID)
    await vi.advanceTimersByTimeAsync(0)
    await runtime.serializeMainTerminalBuffer(PTY_ID)

    expect(runtime.getPaneTerminalAgent(PTY_ID)).toBe('antigravity')
    db.close()
  })

  it('rediscovers foreground agent for a live-idle pane whose foregroundAgent was missing when mail is held unsettled', async () => {
    vi.useFakeTimers()
    let currentForeground: string | null = null
    const db = new OrchestrationDb(':memory:')
    const harness = await createRuntime(db, {
      launchAgent: null,
      foregroundProcess: async () => currentForeground,
      size: { cols: 120, rows: 40 }
    })
    const { runtime, write } = harness
    await runtime.listTerminals()
    // Reattached pane receives live idle title 'agy' while the foreground probe transiently returns null,
    // leaving lastAgentStatusObservedLive=true and foregroundAgent=null while not yet painted since reattach.
    runtime.seedHeadlessTerminal(PTY_ID, '', { cols: 120, rows: 40 })
    runtime.startReattachedOutputClock(PTY_ID)
    runtime.onPtyData(PTY_ID, '\x1b]0;agy\x07', 1)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(4_000)
    expect(runtime.getPaneTerminalAgent(PTY_ID)).toBeNull()

    // Foreground process is now readable as agy; a waiting mail delivery pass must rediscover it
    // instead of exiting early because !isStatuslessPty(pty).
    currentForeground = 'agy'
    const run = createBoundRun(db, 'Recover missing foregroundAgent')
    const message = insertDirectRunMessage(db, run.id, 'Deliver after rediscovery')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(4_000)

    expect(runtime.getPaneTerminalAgent(PTY_ID)).toBe('antigravity')

    const rule = '─'.repeat(80)
    const customStatusLineScreen = [
      '\x1b[2J\x1b[H',
      rule,
      '>',
      rule,
      '╭─ READY | Gemini 4 Neon (High) | 3ef1dd21',
      '├─ ctx 97.5% (1.0M/1.0M)',
      '╰─ 5H 99.5%  AC'
    ].join('\r\n')
    runtime.onPtyData(PTY_ID, customStatusLineScreen, 2)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(10_000)

    expect(pointerCount(write)).toBe(1)
    expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
    db.close()
  })
})
