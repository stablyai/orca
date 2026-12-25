import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import {
  createBoundRun,
  createDatabase,
  createRuntime,
  insertDirectRunMessage,
  isMailboxPointer,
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

const RULE = '─'.repeat(80)
const MINUTE = 60_000

function claudeComposer(beforeCursor = '', afterCursor = '', footer = '? for shortcuts'): string {
  return (
    `\x1b[H\x1b[2J\x1b]0;✳ Claude Code\x07\x1b[21;1H${RULE}\r\n❯ ${beforeCursor}${afterCursor}\r\n` +
    `${RULE}\r\n  ${footer}\x1b[22;${beforeCursor.length + 3}H`
  )
}

async function claudeWithMail() {
  vi.useFakeTimers()
  const db = createDatabase('orca-unsent-draft-mail-hold-')
  const { runtime, write } = await createRuntime(db, {
    launchAgent: 'claude',
    foregroundProcess: 'claude',
    size: { cols: 160, rows: 40 }
  })
  let sequence = 0
  const paint = async (screen: string): Promise<void> => {
    runtime.onPtyData(PTY_ID, screen, ++sequence)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
  }
  write.mockImplementation((_ptyId: string, data: string) => {
    if (isMailboxPointer(data)) {
      runtime.onPtyData(PTY_ID, claudeComposer(data.trim()), ++sequence)
    } else if (data === '\r') {
      runtime.onPtyData(PTY_ID, claudeComposer(), ++sequence)
    }
    return true
  })
  await runtime.listTerminals()
  await paint(claudeComposer())
  await vi.advanceTimersByTimeAsync(4_000)
  const run = createBoundRun(db, 'Unsent draft')
  return {
    db,
    runtime,
    write,
    paint,
    sendMail: () => {
      const message = insertDirectRunMessage(db, run.id, 'Worker finished')
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      return () => db.getMessageById(message.id)?.delivered_at ?? null
    }
  }
}

it('never submits a draft the user left unsent, however old, and delivers once it is gone', async () => {
  const claude = await claudeWithMail()
  try {
    claude.runtime.terminalRunFacts.recordInput(PTY_ID, 'driving', 'do not deploy unless ')
    await claude.paint(claudeComposer('do not deploy unless '))
    const deliveredAt = claude.sendMail()

    await vi.advanceTimersByTimeAsync(45 * MINUTE)
    expect(claude.write).not.toHaveBeenCalled()
    expect(deliveredAt()).toBeNull()

    await claude.paint(claudeComposer())
    await vi.advanceTimersByTimeAsync(10_000)
    expect(pointerCount(claude.write)).toBe(1)
    expect(deliveredAt()).toEqual(expect.any(String))
  } finally {
    claude.db.close()
  }
})

it('holds mail while Claude records tap-mode dictation into an empty composer', async () => {
  const claude = await claudeWithMail()
  try {
    claude.runtime.terminalRunFacts.recordInput(PTY_ID, 'driving', ' ')
    await claude.paint(claudeComposer('', '', '● REC · tap to send'))
    const deliveredAt = claude.sendMail()

    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(claude.write).not.toHaveBeenCalled()

    await claude.paint(claudeComposer())
    await vi.advanceTimersByTimeAsync(10_000)
    expect(deliveredAt()).toEqual(expect.any(String))
  } finally {
    claude.db.close()
  }
})

it.each([
  { shown: 'an undimmed suggestion', before: '', after: 'run the tests' },
  { shown: 'text Orca typed last', before: 'Read your brief', after: '', writer: 'orchestration' },
  { shown: "Orca's own notice", before: 'You have 1 message.', after: '', writer: 'notice' }
])('still delivers after ten minutes over $shown', async ({ before, after, writer }) => {
  const claude = await claudeWithMail()
  const facts = claude.runtime.terminalRunFacts
  try {
    facts.recordInput(PTY_ID, 'driving', 'fix the build\r')
    if (writer === 'orchestration') {
      facts.recordInput(PTY_ID, 'orchestration', before, Date.now() + 1)
    } else if (writer === 'notice') {
      facts.noteTypedMailNotice(PTY_ID, before)
    }
    await claude.paint(claudeComposer(before, after))
    const deliveredAt = claude.sendMail()

    await vi.advanceTimersByTimeAsync(9 * MINUTE)
    expect(pointerCount(claude.write)).toBe(0)
    await vi.advanceTimersByTimeAsync(2 * MINUTE)
    expect(deliveredAt()).toEqual(expect.any(String))
  } finally {
    claude.db.close()
  }
})
