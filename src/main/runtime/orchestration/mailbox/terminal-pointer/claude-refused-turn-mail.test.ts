import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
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
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const RULE = '─'.repeat(80)
const COMPOSER = `\x1b[H\x1b[2J\x1b]0;Claude Code\x07\x1b[21;1H${RULE}\r\n❯ \r\n${RULE}\r\n  ? for shortcuts\x1b[22;3H`

// The terminal shows Claude's empty composer after each report.
it.each([
  ['API Error: 403 Insufficient user quota', 1],
  ['Not logged in · Please run /login', 0],
  ['Please run /login · API Error: 403 OAuth token has been revoked.', 0],
  ['API Error: 403 OAuth token has been revoked. Please obtain a new token.', 0],
  ['Failed to authenticate. API Error: 403 OAuth token has been revoked.', 0]
])('after a turn that failed with "%s", types %i mail notices', async (message, notices) => {
  vi.useFakeTimers()
  const db = createDatabase('orca-claude-refused-mail-')
  const { runtime, write } = await createRuntime(db, {
    launchAgent: 'claude',
    foregroundProcess: 'claude',
    size: { cols: 160, rows: 40 }
  })
  const print = async (data: string): Promise<void> => {
    runtime.parts.ingestion.onPtyData(PTY_ID, data, Date.now())
    await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
  }
  await runtime.parts.queries.listTerminals()
  await print('\x1b]7501;state=working:app=claude-code\x1b\\')
  const encoded = Buffer.from(message).toString('base64')
  await print(`\x1b]7501;state=blocked:app=claude-code:kind=auth:msg=${encoded}\x1b\\${COMPOSER}`)
  await vi.advanceTimersByTimeAsync(4_000)
  const run = createBoundRun(db, 'Refused turn')
  insertDirectRunMessage(db, run.id, 'Next step')
  runtime.parts.mail.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
  await vi.advanceTimersByTimeAsync(60_000)

  expect(pointerCount(write)).toBe(notices)
  db.close()
})
