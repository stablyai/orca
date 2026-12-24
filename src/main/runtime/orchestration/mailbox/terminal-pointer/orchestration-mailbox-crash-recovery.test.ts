import { settledWriteStub } from '../../../../providers/testing/settled-pty-write-stub'
import { hasAutomaticInstallBlockingWork } from '../../../../updater/lifecycle/automatic-install-blocking-work'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createBoundRun,
  createRuntime,
  driveToLiveIdle,
  insertDirectRunMessage,
  LAUNCH_TOKEN,
  PANE_KEY,
  pointerCount,
  PTY_ID,
  registerSecondPane,
  SECOND_TERMINAL_HANDLE,
  temporaryDirectories,
  TERMINAL_HANDLE
} from './orchestration-mailbox-notification-test-harness'
import { checkBoundMailbox } from './orchestration-mailbox-check.test-fixture'

import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { RpcDispatcher } from '../../../rpc/dispatcher'
import { ORCHESTRATION_METHODS } from '../../../rpc/methods/orchestration/orchestration'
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

  it('lets an automatic restart interrupt a mailbox wait, whose repeat gets the mail', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'orca-mailbox-update-restart-'))
    temporaryDirectories.push(directory)
    const dbPath = join(directory, 'orchestration.db')
    const firstDb = new OrchestrationDb(dbPath)
    const first = await createRuntime(firstDb)
    await first.runtime.listTerminals()
    const run = createBoundRun(firstDb, 'Update during a mailbox wait')
    const connection = new AbortController()
    const wait = first.runtime.waitForMessage.bind(first.runtime)
    vi.spyOn(first.runtime, 'waitForMessage').mockImplementationOnce((address, options) => {
      expect(hasAutomaticInstallBlockingWork()).toBe(false)
      const pending = wait(address, options)
      connection.abort()
      return pending
    })
    expect(
      await checkBoundMailbox(first.runtime, { wait: true, signal: connection.signal })
    ).toMatchObject({ count: 0, connectionLost: true })
    const message = insertDirectRunMessage(firstDb, run.id, 'Worker finished')
    firstDb.close()

    const restartedDb = new OrchestrationDb(dbPath)
    const restarted = await createRuntime(restartedDb)
    await restarted.runtime.listTerminals()
    const repeated = await checkBoundMailbox(restarted.runtime, { wait: true })
    expect(repeated.messages).toEqual([expect.objectContaining({ id: message.id })])
    restartedDb.close()
  })

  it('holds an automatic restart until a dispatch settles', async () => {
    const db = new OrchestrationDb(':memory:')
    const { runtime } = await createRuntime(db)
    await registerSecondPane(runtime)
    await runtime.listTerminals()
    const run = createBoundRun(db, 'Update during a dispatch')
    const task = db.createTask({ spec: 'work', runId: run.id })
    vi.spyOn(runtime, 'isTerminalRunningAgent').mockImplementationOnce(async () => {
      expect(hasAutomaticInstallBlockingWork()).toBe(true)
      return false
    })
    const response = await new RpcDispatcher({ runtime, methods: ORCHESTRATION_METHODS }).dispatch({
      id: 'req-dispatch-during-update',
      authToken: 'test-auth-token',
      method: 'orchestration.dispatch',
      orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
      orchestrationCompatibilityEvidence: {
        terminalHandle: TERMINAL_HANDLE,
        paneKey: PANE_KEY,
        launchToken: LAUNCH_TOKEN
      },
      params: { task: task.id, to: SECOND_TERMINAL_HANDLE, from: TERMINAL_HANDLE, inject: true }
    })
    expect(response).toMatchObject({ ok: false, error: { code: 'inject_rejected' } })
    expect(hasAutomaticInstallBlockingWork()).toBe(false)
    db.close()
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
})
