import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  createBoundRun,
  createDatabase,
  createRuntime,
  insertDirectRunMessage,
  isMailboxPointer,
  LAUNCH_TOKEN,
  PANE_KEY,
  pointerCount,
  PTY_ID,
  temporaryDirectories,
  TERMINAL_HANDLE
} from './orchestration-mailbox-notification-test-harness'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => tmpdir()), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: vi.fn(() => null) }
}))

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const RULE = '─'.repeat(60)
const BUSY_COMPOSER_ROWS = ['⠋ Thinking...', RULE, '>', RULE, 'esc to cancel']
const ASK_QUESTION_PICKER_ROWS = [
  'Question',
  RULE,
  'Question 1/1: Which approach should we take?',
  '> 1. Option A (Recommended)',
  '  2. Option B',
  '  ↑/↓ Navigate · enter Select · esc Skip',
  'esc to cancel'
]

function composer(title = 'agy', text = ''): string {
  const first = text ? `> ${text}` : '>'
  return `\x1b[H\x1b[2J\x1b]0;${title}\x07\x1b[21;1H${RULE}\r\n${first}\r\n${RULE}\r\n? for shortcuts\x1b[22;${first.length + 1}H`
}

function screenFrame(rows: readonly string[], title = '⠋ agy'): string {
  return `\x1b[H\x1b[2J\x1b]0;${title}\x07\x1b[20;1H${rows.join('\r\n')}`
}

function enterCount(write: ReturnType<typeof vi.fn>): number {
  return write.mock.calls.filter(([, payload]) => payload === '\r').length
}

function stagedPointerText(write: ReturnType<typeof vi.fn>): string {
  const call = write.mock.calls.find(([, payload]) => isMailboxPointer(payload))
  return String(call?.[1] ?? '').trim()
}

function agyHookRow(
  state: 'waiting' | 'working',
  at: number,
  launchToken = LAUNCH_TOKEN
): AgentStatusIpcPayload {
  return {
    paneKey: PANE_KEY,
    connectionId: null,
    launchToken,
    receivedAt: at,
    stateStartedAt: at,
    state,
    prompt: 'Coordinate workers',
    agentType: 'antigravity',
    toolName: 'ask_question'
  }
}

describe('Antigravity turn-end hook and interactive picker mail gate (#61854)', () => {
  it('holds mid-turn mail pre-write while PreToolUse ask_question hook is waiting, delivers on PostToolUse clear, and falls back to picker screen without stale-incarnation wedge', async () => {
    vi.useFakeTimers()
    const db = createDatabase('orca-agy-hook-ask-question-hold-')
    let hookRows: AgentStatusIpcPayload[] = []
    const { runtime, write } = await createRuntime(db, {
      launchAgent: 'antigravity',
      foregroundProcess: 'agy',
      size: { cols: 120, rows: 40 },
      getAgentStatusSnapshotForPane: () => hookRows
    })
    try {
      await runtime.listTerminals()
      runtime.onPtyData(PTY_ID, screenFrame(BUSY_COMPOSER_ROWS), 1)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(1_000)

      hookRows = [agyHookRow('waiting', Date.now())]
      const run = createBoundRun(db, 'Hook ask_question pre-write hold')
      const message = insertDirectRunMessage(db, run.id, 'Worker finished')
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(6_000)

      expect(runtime.readTerminalMailHold(`run:${run.id}`)).toEqual({ kind: 'prompt' })
      expect(write).not.toHaveBeenCalled()
      expect(db.getMessageById(message.id)?.delivered_at).toBeNull()

      // Navigating the open picker with an arrow key must not clear the hook hold before PostToolUse.
      runtime.terminalRunFacts.recordInput(PTY_ID, 'driving', '\x1b[B')
      await vi.advanceTimersByTimeAsync(6_000)
      expect(write).not.toHaveBeenCalled()

      hookRows = [agyHookRow('working', Date.now())]
      await vi.advanceTimersByTimeAsync(4_000)
      expect(pointerCount(write)).toBe(1)
      expect(enterCount(write)).toBe(1)
      expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))

      // Screen fallback without hooks: an ask_question numbered picker holds pre-write too.
      hookRows = []
      runtime.onPtyData(PTY_ID, screenFrame(ASK_QUESTION_PICKER_ROWS), 2)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(1_000)

      const secondMessage = insertDirectRunMessage(db, run.id, 'Second worker finished')
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(6_000)
      expect(runtime.readTerminalMailHold(`run:${run.id}`)).toEqual({ kind: 'prompt' })
      expect(pointerCount(write)).toBe(1)
      expect(db.getMessageById(secondMessage.id)?.delivered_at).toBeNull()

      // Picker closes; a stale waiting row from a previous launchToken must not block delivery.
      hookRows = [agyHookRow('waiting', Date.now(), 'stale-previous-incarnation-token')]
      runtime.onPtyData(PTY_ID, screenFrame(BUSY_COMPOSER_ROWS), 3)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(6_000)
      expect(pointerCount(write)).toBe(2)
      expect(enterCount(write)).toBe(2)
      expect(db.getMessageById(secondMessage.id)?.delivered_at).toEqual(expect.any(String))
    } finally {
      db.close()
    }
  })

  it('defers pre-Enter when Antigravity PreToolUse ask_question hook arrives after pointer staging', async () => {
    vi.useFakeTimers()
    const db = createDatabase('orca-agy-hook-preenter-hold-')
    let hookRows: AgentStatusIpcPayload[] = []
    const { runtime, write } = await createRuntime(db, {
      launchAgent: 'antigravity',
      foregroundProcess: 'agy',
      size: { cols: 120, rows: 40 },
      getAgentStatusSnapshotForPane: () => hookRows
    })
    try {
      await runtime.listTerminals()
      runtime.onPtyData(PTY_ID, composer(), 1)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)

      const run = createBoundRun(db, 'Pre-Enter hook hold')
      const message = insertDirectRunMessage(db, run.id, 'Check status')
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(100)
      expect(pointerCount(write)).toBe(1)
      expect(enterCount(write)).toBe(0)

      hookRows = [agyHookRow('waiting', Date.now())]
      await vi.advanceTimersByTimeAsync(6_000)
      expect(enterCount(write)).toBe(0)
      expect(db.getMessageById(message.id)?.delivered_at).toBeNull()

      const staged = stagedPointerText(write)
      let seq = 2
      write.mockImplementation((_ptyId: string, data: string) => {
        if (data === '\r') {
          runtime.onPtyData(PTY_ID, composer(), ++seq)
        }
        return true
      })
      runtime.onPtyData(PTY_ID, composer('agy', staged), seq)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      hookRows = [agyHookRow('working', Date.now())]
      await vi.advanceTimersByTimeAsync(6_000)
      expect(pointerCount(write)).toBe(1)
      expect(enterCount(write)).toBe(1)
      expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
    } finally {
      db.close()
    }
  })
})
