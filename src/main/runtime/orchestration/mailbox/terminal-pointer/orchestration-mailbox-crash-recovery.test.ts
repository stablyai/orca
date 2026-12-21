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
const CODEX_PLAN_MENU = [
  '  Proposed plan: fix the config restore',
  '',
  '  implement this plan?',
  '  > 1. Yes, implement this plan',
  '    2. No, stay in plan mode',
  '  enter select · esc back'
].join('\r\n')

const CODEX_READY_SCREEN = [
  '\x1b[2J\x1b[H',
  '>_ OpenAI Codex (v0.158.0)',
  '',
  '  model:     gpt-5.2-codex   /model to change',
  '  directory: /Users/welpher/coding/orca',
  '',
  '› Ask Codex to do anything',
  '  ? for shortcuts'
].join('\r\n')

async function reattachedIdleClaude() {
  vi.useFakeTimers()
  const db = new OrchestrationDb(':memory:')
  const harness = await createRuntime(db, { launchAgent: 'claude', foregroundProcess: 'claude' })
  const { runtime } = harness
  await runtime.listTerminals()
  // A restart reattached this idle process: its composer was drawn before Orca started, and its
  // status comes back from its last hook report.
  vi.spyOn(agentHookServer, 'readRestoredAgentStatus').mockResolvedValue({
    state: 'done',
    turnEndedAt: Date.now()
  })
  runtime.startReattachedOutputClock(PTY_ID)
  runtime.restoreReattachedAgentStatus(PTY_ID)
  await vi.advanceTimersByTimeAsync(0)
  await runtime.serializeMainTerminalBuffer(PTY_ID)
  return { db, ...harness }
}

async function reattachedCodex(
  report: {
    state: string
    sessionBoundary?: boolean
    turnEndedAt?: number
    hookEventName?: string
    agentType?: string
    hostTurn?: { currentTurnKey: string; completed?: { turnKey: string } }
  } | null,
  retainedText?: string
) {
  vi.useFakeTimers()
  const db = new OrchestrationDb(':memory:')
  const harness = await createRuntime(db, { launchAgent: 'codex', foregroundProcess: 'codex' })
  const { runtime } = harness
  await runtime.listTerminals()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this test names only the payload pick the read returns.
  vi.spyOn(agentHookServer, 'readRestoredAgentStatus').mockResolvedValue(report as never)
  if (retainedText !== undefined) {
    runtime.seedTerminalRestoreTail(PTY_ID, { text: retainedText })
  }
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
      turnEndedAt: Date.now() - 5_000,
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

  it('delivers to a reattached Codex whose rest was restated after a completed turn', async () => {
    // Its saved row says done + sessionBoundary: at rest, not a startup, but no trusted-screen rules.
    const { db, runtime, write } = await reattachedCodex({
      state: 'done',
      sessionBoundary: true,
      turnEndedAt: Date.now() - 4 * 24 * 60 * 60_000
    })
    const run = createBoundRun(db, 'Codex rest Run')
    const message = insertDirectRunMessage(db, run.id, 'After restart')
    runtime.onPtyData(PTY_ID, CODEX_READY_SCREEN, 2)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(write)).toBe(1)
    expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
    db.close()
  })

  it('does not adopt a rest a session start carried over from the previous row', async () => {
    // A real SessionStart restates the row it replaced, turnEndedAt included; that rest is not this session's.
    const { db, runtime, write } = await reattachedCodex(
      {
        state: 'done',
        sessionBoundary: true,
        turnEndedAt: Date.now() - 60_000,
        hookEventName: 'SessionStart'
      },
      CODEX_READY_SCREEN
    )
    const run = createBoundRun(db, 'Codex session start Run')
    insertDirectRunMessage(db, run.id, 'While a new session starts')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(write)).toBe(0)
    expect(runtime.readTerminalMailHold(TERMINAL_HANDLE)?.kind).toBe('unverified')
    db.close()
  })

  it('does not adopt a carried end without its own completed turn', async () => {
    // A restatement can drop hookEventName; the host turn proves the end belongs to another turn.
    const { db, runtime, write } = await reattachedCodex(
      {
        state: 'done',
        sessionBoundary: true,
        turnEndedAt: Date.now() - 60_000,
        hostTurn: { currentTurnKey: 'turn:2', completed: { turnKey: 'turn:1' } }
      },
      CODEX_READY_SCREEN
    )
    const run = createBoundRun(db, 'Codex carried Run')
    insertDirectRunMessage(db, run.id, 'While a carried rest is shown')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(write)).toBe(0)
    expect(runtime.readTerminalMailHold(TERMINAL_HANDLE)?.kind).toBe('unverified')
    db.close()
  })

  it('does not adopt a session-end rest for an agent without trusted-screen rules', async () => {
    const { db, runtime, write } = await reattachedCodex(
      {
        state: 'done',
        sessionBoundary: true,
        turnEndedAt: Date.now() - 60_000,
        hookEventName: 'agent_end'
      },
      CODEX_READY_SCREEN
    )
    const run = createBoundRun(db, 'Codex agent-end Run')
    insertDirectRunMessage(db, run.id, 'While a session end is shown')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(write)).toBe(0)
    expect(runtime.readTerminalMailHold(TERMINAL_HANDLE)?.kind).toBe('unverified')
    db.close()
  })

  it('does not adopt a restored row that names another agent', async () => {
    const { db, runtime, write } = await reattachedCodex(
      { state: 'done', agentType: 'claude' },
      CODEX_READY_SCREEN
    )
    const run = createBoundRun(db, 'Codex other-agent Run')
    insertDirectRunMessage(db, run.id, 'While another agent row is restored')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(write)).toBe(0)
    expect(runtime.readTerminalMailHold(TERMINAL_HANDLE)?.kind).toBe('unverified')
    db.close()
  })

  it('does not adopt a restored Codex rest over its retained plan menu', async () => {
    // The turn reported done, but the menu owns the keyboard; idle here would let delivery pick a choice.
    const { db, runtime, write } = await reattachedCodex(
      { state: 'done', sessionBoundary: true, turnEndedAt: Date.now() - 4 * 24 * 60 * 60_000 },
      CODEX_PLAN_MENU
    )
    const run = createBoundRun(db, 'Codex menu Run')
    insertDirectRunMessage(db, run.id, 'While the plan menu is open')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(write)).toBe(0)
    expect(runtime.readTerminalMailHold(TERMINAL_HANDLE)?.kind).toBe('unverified')
    db.close()
  })

  it('still holds mail to a session start that has not completed a turn', async () => {
    const { db, runtime, write } = await reattachedCodex({
      state: 'done',
      sessionBoundary: true
    })
    const run = createBoundRun(db, 'Codex start Run')
    insertDirectRunMessage(db, run.id, 'While Codex starts')
    runtime.onPtyData(PTY_ID, CODEX_READY_SCREEN, 2)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(write)).toBe(0)
    expect(runtime.readTerminalMailHold(TERMINAL_HANDLE)?.kind).toBe('unverified')
    db.close()
  })
})
