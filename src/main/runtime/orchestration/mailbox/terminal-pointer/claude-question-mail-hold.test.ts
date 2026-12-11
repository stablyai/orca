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
  PANE_KEY,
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
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const RULE = '─'.repeat(80)
// Captured from Claude Code 2.1.341.
const QUESTION_BOX = [
  RULE,
  '  Ask · Color',
  '  Which color do you prefer?',
  '  ❯ 1. Red',
  '       A warm, bold color often tied to energy and passion.',
  '    2. Blue',
  '       A cool, calm color often tied to trust and stability.',
  '    3. Type something else',
  '  ↑/↓ to navigate · enter to select · esc to cancel'
]
const COMPOSER = [RULE, '❯ ', RULE]

function paint(lines: readonly string[]): string {
  return `\x1b[H\x1b[2J\x1b]0;✳ Claude Code\x07\x1b[20;1H${lines.join('\r\n')}`
}

describe('Claude question box mail hold', () => {
  it.each([1, 11, 31])(
    'types no wake into a question box left open %i minutes',
    async (minutesOpen) => {
      vi.useFakeTimers()
      const askedAt = Date.now() - minutesOpen * 60_000
      const askRow: AgentStatusIpcPayload = {
        paneKey: PANE_KEY,
        terminalHandle: TERMINAL_HANDLE,
        connectionId: null,
        agentType: 'claude',
        state: 'waiting',
        prompt: '',
        toolName: 'AskUserQuestion',
        receivedAt: askedAt,
        stateStartedAt: askedAt
      }
      const db = createDatabase('orca-claude-question-hold-')
      const { runtime, write } = await createRuntime(db, {
        launchAgent: 'claude',
        foregroundProcess: 'claude',
        size: { cols: 120, rows: 40 },
        getAgentStatusSnapshotForPane: (paneKey) => (paneKey === PANE_KEY ? [askRow] : [])
      })
      try {
        await runtime.listTerminals()
        runtime.onPtyData(PTY_ID, paint(QUESTION_BOX), 1)
        await runtime.serializeMainTerminalBuffer(PTY_ID)
        await vi.advanceTimersByTimeAsync(4_000)

        const run = createBoundRun(db, 'Question box hold')
        const message = insertDirectRunMessage(db, run.id, 'Worker finished')
        runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
        await vi.advanceTimersByTimeAsync(10_000)

        expect(runtime.readTerminalMailHold(`run:${run.id}`)).toEqual({ kind: 'prompt' })
        expect(write).not.toHaveBeenCalled()
        expect(db.getMessageById(message.id)?.delivered_at).toBeNull()

        // A dismissed box (Esc posts no hook) leaves the row waiting; the screen releases the hold.
        runtime.onPtyData(PTY_ID, paint(COMPOSER), 2)
        await runtime.serializeMainTerminalBuffer(PTY_ID)
        expect(runtime.readTerminalMailHold(`run:${run.id}`)).toBeNull()
        await vi.advanceTimersByTimeAsync(60_000)
        expect(write.mock.calls.map(([, data]) => isMailboxPointer(data) || data)).toEqual([
          true,
          '\r'
        ])
        expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
      } finally {
        db.close()
      }
    }
  )
})
