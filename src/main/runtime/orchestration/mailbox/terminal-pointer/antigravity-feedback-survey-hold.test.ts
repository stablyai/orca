import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createBoundRun,
  createDatabase,
  createRuntime,
  insertDirectRunMessage,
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

const AGY_DONE = '\x1b]7501;state=done:app=antigravity\x07'
const RULE = '─'.repeat(60)
const FOOTER = '? for shortcuts                    auto · Gemini 4 Neon · medium'

function composerFrame(): string {
  return `\x1b[H\x1b[2J\x1b]0;agy\x07\x1b[21;1H${RULE}\r\n>\r\n${RULE}\r\n${FOOTER}\x1b[22;2H`
}

// agy 1.5.25 swaps its composer for the survey after a turn (captured from a live worker pane).
function surveyFrame(): string {
  return [
    '\x1b[H\x1b[2J\x1b]0;agy\x07\x1b[20;1H',
    '  Completed the task and reported worker_done to the coordinator.\r\n\r\n',
    " \x1b[1mHow's the CLI experience so far? Help us improve:\r\n",
    '\x1b[0m \x1b[94m[1] Good  [2] Fine  [3] Bad  [0] Skip\r\n\r\n',
    `\x1b[90m${FOOTER}\x1b[0m\x1b[?25l`
  ].join('')
}

describe('Antigravity feedback survey hold (#46285)', () => {
  it('holds mail while agy shows its feedback survey after agy reports done, then delivers once it closes', async () => {
    vi.useFakeTimers()
    const db = createDatabase('orca-agy-feedback-survey-')
    const { runtime, write } = await createRuntime(db, {
      launchAgent: 'antigravity',
      foregroundProcess: 'agy',
      size: { cols: 120, rows: 40 }
    })
    try {
      await runtime.listTerminals()
      runtime.onPtyData(PTY_ID, composerFrame(), 1)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)

      runtime.onPtyData(PTY_ID, `${AGY_DONE}${surveyFrame()}`, 2)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)

      const run = createBoundRun(db, 'Follow-up behind the feedback survey')
      const message = insertDirectRunMessage(db, run.id, 'Next task')
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(10_000)

      expect(runtime.readTerminalMailHold(`run:${run.id}`)).toEqual({ kind: 'feedback-survey' })
      expect(write).not.toHaveBeenCalled()
      expect(db.getMessageById(message.id)?.delivered_at).toBeNull()

      runtime.onPtyData(PTY_ID, composerFrame(), 3)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(10_000)

      expect(pointerCount(write)).toBe(1)
      expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
    } finally {
      db.close()
    }
  })
})
