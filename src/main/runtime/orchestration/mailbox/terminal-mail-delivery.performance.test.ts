import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import {
  createBoundRun,
  createDatabase,
  createRuntime,
  insertDirectRunMessage,
  PTY_ID,
  temporaryDirectories,
  TERMINAL_HANDLE
} from './terminal-pointer/orchestration-mailbox-notification-test-harness'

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

// #104238: each request resizes the terminal twice, and mail can wait on a silent program for hours.
it.each([10, 100])(
  'asks a silent program for five repaints, not more, in %i minutes',
  async (minutes) => {
    vi.useFakeTimers()
    const db = createDatabase('orca-silent-repaint-')
    try {
      const { runtime, requestRepaint } = await createRuntime(db, {
        launchAgent: 'droid',
        foregroundProcess: 'droid'
      })
      const { ingestion, mail, queries, records } = runtime.parts
      await queries.listTerminals()
      ingestion.onPtyData(PTY_ID, '\x1b]0;droid ready\x07| > ', Date.now())
      await vi.advanceTimersByTimeAsync(4_000)
      records.terminalRunFacts.recordInput(PTY_ID, 'driving', '\x1b')
      requestRepaint.mockClear()
      insertDirectRunMessage(db, createBoundRun(db, 'Silent').id, 'Mail')
      mail.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(minutes * 60_000)
      expect(requestRepaint).toHaveBeenCalledTimes(5)
    } finally {
      db.close()
    }
  }
)
