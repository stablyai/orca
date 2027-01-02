import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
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

const RULE = '─'.repeat(60)

const STANDARD_PROMPT_ROWS = [
  'Command',
  RULE,
  'Requesting permission for:',
  "   printf 'two\\n'",
  'Run this command?',
  '> 1. Yes, run command',
  '  2. No, cancel',
  '  ↑/↓ Navigate · tab Amend',
  'esc to cancel'
]

function agyComposer(text = '', title = 'agy'): string {
  const lines = text ? text.split('\n') : ['']
  const first = lines[0] ? `> ${lines[0]}` : '>'
  const rest = lines.slice(1).map((line) => `  ${line}`)
  const body = [first, ...rest].join('\r\n')
  const cursorRow = 22 + rest.length
  const cursorCol = rest.length > 0 ? (rest.at(-1)?.length ?? 0) + 1 : first.length + 1
  return `\x1b[H\x1b[2J\x1b]0;${title}\x07\x1b[21;1H${RULE}\r\n${body}\r\n${RULE}\r\n? for shortcuts\x1b[${cursorRow};${cursorCol}H`
}

function promptFrame(rows: readonly string[] = STANDARD_PROMPT_ROWS, title = 'agy'): string {
  return `\x1b[H\x1b[2J\x1b]0;${title}\x07\x1b[20;1H${rows.join('\r\n')}`
}

function enterCount(write: ReturnType<typeof vi.fn>): number {
  return write.mock.calls.filter(([, payload]) => payload === '\r').length
}

function stagedPointerText(write: ReturnType<typeof vi.fn>): string {
  const call = write.mock.calls.find(([, payload]) => isMailboxPointer(payload))
  return String(call?.[1] ?? '').trim()
}

describe('Deferred mail Enter composer ownership verification (STA-23136)', () => {
  it('never submits a paused user draft on deferred agy Enter resume and delivers once the draft clears', async () => {
    vi.useFakeTimers()
    const db = createDatabase('orca-agy-deferred-user-draft-')
    const { runtime, write } = await createRuntime(db, {
      launchAgent: 'antigravity',
      foregroundProcess: 'agy',
      size: { cols: 120, rows: 40 }
    })
    try {
      await runtime.parts.queries.listTerminals()
      runtime.parts.ingestion.onPtyData(PTY_ID, agyComposer(), Date.now())
      await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(6_000)

      const run = createBoundRun(db, 'Deferred agy Enter vs paused user draft')
      const message = insertDirectRunMessage(db, run.id, 'Do not submit user draft')
      runtime.parts.mail.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(100)

      expect(pointerCount(write)).toBe(1)
      expect(enterCount(write)).toBe(0)

      // Open a permission prompt before Enter fires so the flight defers.
      runtime.parts.ingestion.onPtyData(PTY_ID, promptFrame(), Date.now())
      await vi.advanceTimersByTimeAsync(1_000)
      expect(enterCount(write)).toBe(0)

      // Prompt clears and the user replaces the composer with their own draft, then pauses > 1.5 s.
      runtime.parts.records.terminalRunFacts.recordInput(PTY_ID, 'driving', 'please refactor auth')
      runtime.parts.ingestion.onPtyData(PTY_ID, agyComposer('please refactor auth'), Date.now())
      await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(10_000)

      expect(pointerCount(write)).toBe(1)
      expect(enterCount(write)).toBe(0)
      expect(db.inbox.getMessageById(message.id)).toMatchObject({
        delivered_at: null,
        pointer_enter_pending: 0
      })
      expect(runtime.parts.mail.orchestrationMailboxPointerDelivery.hasDeferredEnter(PTY_ID)).toBe(
        false
      )
      expect(runtime.parts.mail.readTerminalMailHold(`run:${run.id}`)).toEqual({ kind: 'draft' })

      // Once the user submits/clears their draft, the armed recheck stages and submits the unread mail cleanly.
      write.mockImplementation((_ptyId: string, data: string) => {
        if (isMailboxPointer(data)) {
          runtime.parts.ingestion.onPtyData(PTY_ID, agyComposer(data.trim()), Date.now())
        } else if (data === '\r') {
          runtime.parts.ingestion.onPtyData(PTY_ID, agyComposer(), Date.now())
        }
        return true
      })
      runtime.parts.ingestion.onPtyData(PTY_ID, agyComposer(), Date.now())
      await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(6_000)

      expect(pointerCount(write)).toBe(2)
      expect(enterCount(write)).toBe(1)
      expect(db.inbox.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
    } finally {
      db.close()
    }
  })

  it('never presses bare Enter or stamps delivered_at when a deferred agy composer was cleared', async () => {
    vi.useFakeTimers()
    const db = createDatabase('orca-agy-deferred-cleared-composer-')
    const { runtime, write } = await createRuntime(db, {
      launchAgent: 'antigravity',
      foregroundProcess: 'agy',
      size: { cols: 120, rows: 40 }
    })
    try {
      await runtime.parts.queries.listTerminals()
      let seq = 1
      runtime.parts.ingestion.onPtyData(PTY_ID, agyComposer(), seq)
      await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)

      const run = createBoundRun(db, 'Deferred agy Enter cleared composer')
      const message = insertDirectRunMessage(db, run.id, 'Notice wiped by prompt')
      runtime.parts.mail.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(100)

      expect(pointerCount(write)).toBe(1)
      expect(enterCount(write)).toBe(0)

      runtime.parts.ingestion.onPtyData(PTY_ID, promptFrame(), ++seq)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(enterCount(write)).toBe(0)

      // Prompt clears to an EMPTY composer (staged pointer was lost).
      runtime.parts.ingestion.onPtyData(PTY_ID, agyComposer(), ++seq)
      await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)

      // The 2 s recheck must NOT press Enter or stamp delivered_at for flight #1; instead it
      // releases its claim and redrives a fresh pointer into the clean composer before any Enter.
      await vi.advanceTimersByTimeAsync(1_500)
      expect(enterCount(write)).toBe(0)
      expect(pointerCount(write)).toBe(2)
      expect(db.inbox.getMessageById(message.id)?.delivered_at).toBeNull()

      // The freshly re-staged pointer then submits cleanly 500 ms later (sequence: [PTR, PTR, ENTER]).
      await vi.advanceTimersByTimeAsync(3_000)
      expect(pointerCount(write)).toBe(2)
      expect(enterCount(write)).toBe(1)
      expect(write.mock.calls.map(([, payload]) => (payload === '\r' ? 'ENTER' : 'PTR'))).toEqual([
        'PTR',
        'PTR',
        'ENTER'
      ])
      expect(db.inbox.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
    } finally {
      db.close()
    }
  })

  it('releases a cleared-composer deferred agy Enter with zero Enters and no re-stage if mail was already read', async () => {
    vi.useFakeTimers()
    const db = createDatabase('orca-agy-deferred-cleared-read-')
    const { runtime, write } = await createRuntime(db, {
      launchAgent: 'antigravity',
      foregroundProcess: 'agy',
      size: { cols: 120, rows: 40 }
    })
    try {
      await runtime.parts.queries.listTerminals()
      let seq = 1
      runtime.parts.ingestion.onPtyData(PTY_ID, agyComposer(), seq)
      await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)

      const run = createBoundRun(db, 'Deferred agy Enter cleared after read')
      const message = insertDirectRunMessage(db, run.id, 'Already checked')
      runtime.parts.mail.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(100)

      expect(pointerCount(write)).toBe(1)
      expect(enterCount(write)).toBe(0)

      runtime.parts.ingestion.onPtyData(PTY_ID, promptFrame(), ++seq)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(enterCount(write)).toBe(0)

      db.inbox.markAsRead([message.id], { kind: 'terminal', handle: TERMINAL_HANDLE })
      runtime.parts.ingestion.onPtyData(PTY_ID, agyComposer(), ++seq)
      await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(6_000)

      expect(pointerCount(write)).toBe(1)
      expect(enterCount(write)).toBe(0)
      expect(db.inbox.getMessageById(message.id)).toMatchObject({
        read: 1,
        delivered_at: null,
        pointer_enter_pending: 0
      })
    } finally {
      db.close()
    }
  })

  it('re-defers when user typing starts during the pre-Enter screen catch-up await', async () => {
    vi.useFakeTimers()
    const db = createDatabase('orca-deferred-typing-during-catchup-')
    const { runtime, write } = await createRuntime(db, {
      launchAgent: 'antigravity',
      foregroundProcess: 'agy',
      size: { cols: 120, rows: 40 }
    })
    try {
      await runtime.parts.queries.listTerminals()
      let seq = 1
      runtime.parts.ingestion.onPtyData(PTY_ID, agyComposer(), seq)
      await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)

      const run = createBoundRun(db, 'Typing lands during pre-Enter catch-up')
      const message = insertDirectRunMessage(db, run.id, 'Hold on mid-await keystroke')
      runtime.parts.mail.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(100)
      const staged = stagedPointerText(write)

      runtime.parts.ingestion.onPtyData(PTY_ID, promptFrame(), ++seq)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(enterCount(write)).toBe(0)

      // Inject a live keystroke while prepareScreenBeforeEnter is awaiting catch-up on the next resume.
      let injectedKeystroke = false
      const holds = runtime.parts.input.terminalInputHolds
      const originalPrepare = holds.prepareScreenBeforeEnter.bind(holds)
      vi.spyOn(holds, 'prepareScreenBeforeEnter').mockImplementation(
        async (ptyId: unknown, options: unknown) => {
          const targetPtyId = String(ptyId)
          const deferred =
            typeof options === 'object' &&
            options !== null &&
            'deferred' in options &&
            options.deferred === true
          await originalPrepare(targetPtyId, deferred ? { deferred: true } : undefined)
          if (deferred && !injectedKeystroke) {
            injectedKeystroke = true
            runtime.parts.records.terminalRunFacts.recordInput(targetPtyId, 'driving', 'x')
          }
        }
      )

      runtime.parts.ingestion.onPtyData(PTY_ID, agyComposer(staged), ++seq)
      await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)

      // First deferred resume sees the mid-await keystroke and re-defers instead of pressing Enter.
      await vi.advanceTimersByTimeAsync(1_600)
      expect(injectedKeystroke).toBe(true)
      expect(enterCount(write)).toBe(0)
      expect(db.inbox.getMessageById(message.id)?.delivered_at).toBeNull()
      expect(runtime.parts.mail.orchestrationMailboxPointerDelivery.hasDeferredEnter(PTY_ID)).toBe(
        true
      )
    } finally {
      db.close()
    }
  })
})
