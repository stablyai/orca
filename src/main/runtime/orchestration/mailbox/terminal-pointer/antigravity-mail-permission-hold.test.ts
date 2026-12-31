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
  registerSecondPane,
  SECOND_PANE_KEY,
  SECOND_PTY_ID,
  SECOND_TERMINAL_HANDLE,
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

function composer(title = 'agy', text = ''): string {
  const lines = text ? text.split('\n') : ['']
  const first = lines[0] ? `> ${lines[0]}` : '>'
  const rest = lines.slice(1).map((line) => `  ${line}`)
  const body = [first, ...rest].join('\r\n')
  const cursorRow = 22 + rest.length
  const cursorCol = rest.length > 0 ? (rest.at(-1)?.length ?? 0) + 1 : first.length + 1
  return `\x1b[H\x1b[2J\x1b]0;${title}\x07\x1b[21;1H${RULE}\r\n${body}\r\n${RULE}\r\n? for shortcuts\x1b[${cursorRow};${cursorCol}H`
}

function stagedPointerText(write: ReturnType<typeof vi.fn>): string {
  const call = write.mock.calls.find(([, payload]) => isMailboxPointer(payload))
  return String(call?.[1] ?? '').trim()
}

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

const STANDING_ONLY_PROMPT_ROWS = [
  'Command',
  RULE,
  'Run this command?',
  "> 1. Yes, and always allow 'echo' in this conversation",
  '  2. Yes, use Auto mode until you exit',
  '  ↑/↓ Navigate',
  'esc to cancel'
]

function promptFrame(rows: readonly string[] = STANDARD_PROMPT_ROWS, title = 'agy'): string {
  return `\x1b[H\x1b[2J\x1b]0;${title}\x07\x1b[20;1H${rows.join('\r\n')}`
}

function enterCount(write: ReturnType<typeof vi.fn>): number {
  return write.mock.calls.filter(([, payload]) => payload === '\r').length
}

describe('Antigravity mail wake permission hold (#56897)', () => {
  it('blocks pre-write staging on standard and standing-only agy permission prompts without typing digit 1, then delivers once cleared', async () => {
    for (const [label, rows] of [
      ['standard', STANDARD_PROMPT_ROWS],
      ['standing-only', STANDING_ONLY_PROMPT_ROWS]
    ] as const) {
      vi.useFakeTimers()
      const db = createDatabase(`orca-agy-perm-prewrite-${label}-`)
      const { runtime, write } = await createRuntime(db, {
        launchAgent: 'antigravity',
        foregroundProcess: 'agy',
        size: { cols: 120, rows: 40 }
      })
      try {
        await runtime.parts.queries.listTerminals()
        runtime.parts.ingestion.onPtyData(PTY_ID, composer(), 1)
        await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
        await vi.advanceTimersByTimeAsync(4_000)

        runtime.parts.ingestion.onPtyData(PTY_ID, promptFrame(rows), 2)
        await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
        await vi.advanceTimersByTimeAsync(4_000)

        const run = createBoundRun(db, `Permission pre-write hold (${label})`)
        const message = insertDirectRunMessage(db, run.id, 'Approved: ok')
        runtime.parts.mail.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
        await vi.advanceTimersByTimeAsync(10_000)

        expect(runtime.parts.mail.readTerminalMailHold(`run:${run.id}`)).toEqual({ kind: 'prompt' })
        expect(write).not.toHaveBeenCalled()
        expect(db.inbox.getMessageById(message.id)?.delivered_at).toBeNull()

        runtime.parts.ingestion.onPtyData(PTY_ID, composer(), 3)
        await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
        await vi.advanceTimersByTimeAsync(10_000)

        expect(pointerCount(write)).toBe(1)
        expect(enterCount(write)).toBe(1)
        expect(db.inbox.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
      } finally {
        db.close()
      }
    }
  })

  it('catches up lagging writes before Enter, defers without pressing Enter into a prompt, and resumes via recheck on a title-silent agy pane', async () => {
    vi.useFakeTimers()
    const db = createDatabase('orca-agy-perm-preenter-liveness-')
    const { runtime, write } = await createRuntime(db, {
      launchAgent: 'antigravity',
      foregroundProcess: 'agy',
      size: { cols: 120, rows: 40 }
    })
    try {
      await runtime.parts.queries.listTerminals()
      runtime.parts.ingestion.onPtyData(PTY_ID, composer(), 1)
      await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)

      const run = createBoundRun(db, 'Prompt opens after wake staged')
      const message = insertDirectRunMessage(db, run.id, 'Approved: ok')
      runtime.parts.mail.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(100)

      // Wake text was staged, Enter timer (500 ms) has not fired yet.
      expect(write.mock.calls.filter(([, payload]) => isMailboxPointer(payload))).toHaveLength(1)
      expect(enterCount(write)).toBe(0)

      // Prompt arrives right before Enter without awaiting writeChain (tests caught-up pre-Enter check)
      // and without changing the terminal title.
      runtime.parts.ingestion.onPtyData(PTY_ID, promptFrame(STANDARD_PROMPT_ROWS), 2)
      await vi.advanceTimersByTimeAsync(10_000)

      // Enter must remain withheld while the prompt stays open.
      expect(enterCount(write)).toBe(0)
      expect(db.inbox.getMessageById(message.id)?.delivered_at).toBeNull()

      // Prompt clears back to the composer still holding the staged pointer with NO title change
      // (no observeAgentIdle edge): the armed delivery recheck must resume the deferred Enter
      // without typing a duplicate wake, and agy clears its composer when Enter lands.
      const staged = stagedPointerText(write)
      let seq = 3
      write.mockImplementation((_ptyId: string, data: string) => {
        if (data === '\r') {
          runtime.parts.ingestion.onPtyData(PTY_ID, composer(), ++seq)
        }
        return true
      })
      runtime.parts.ingestion.onPtyData(PTY_ID, composer('agy', staged), seq)
      await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(6_000)

      expect(pointerCount(write)).toBe(1)
      expect(enterCount(write)).toBe(1)
      expect(db.inbox.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
    } finally {
      db.close()
    }
  })

  it('releases a blocked owner deferred Enter on mailbox handover without clearing the new owner watermark', async () => {
    vi.useFakeTimers()
    const db = createDatabase('orca-deferred-handover-unblock-')
    const { runtime, write } = await createRuntime(db, {
      launchAgent: 'antigravity',
      foregroundProcess: 'agy',
      size: { cols: 120, rows: 40 }
    })
    try {
      await registerSecondPane(runtime)
      await runtime.parts.queries.listTerminals()
      runtime.parts.ingestion.onPtyData(PTY_ID, composer('agy'), 1)
      await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
      runtime.parts.ingestion.onPtyData(
        SECOND_PTY_ID,
        `\x1b[H\x1b[2J\x1b]0;Codex done\x07\x1b[21;1H${RULE}\r\n>\r\n${RULE}\r\n? for shortcuts`,
        1
      )
      await runtime.parts.screens.serializeMainTerminalBuffer(SECOND_PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)

      const run = createBoundRun(db, 'Handover while old owner Enter is deferred')
      const mailbox = `run:${run.id}`
      const message = insertDirectRunMessage(db, run.id, 'Deliver after handover')
      runtime.parts.mail.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(100)

      expect(
        write.mock.calls.filter(([id, payload]) => id === PTY_ID && isMailboxPointer(payload))
      ).toHaveLength(1)
      expect(enterCount(write)).toBe(0)

      // Block PTY A with an open permission prompt and neutral status so its Enter defers.
      runtime.parts.ingestion.onPtyData(PTY_ID, promptFrame(STANDARD_PROMPT_ROWS, 'agy'), 2)
      const ptyA = runtime.parts.records.ptysById.get(PTY_ID)
      expect(ptyA).toBeDefined()
      ptyA!.lastAgentStatus = null
      ptyA!.lastAgentStatusObservedLive = true
      await vi.advanceTimersByTimeAsync(1_000)

      expect(runtime.parts.mail.orchestrationMailboxPointerDelivery.hasDeferredEnter(PTY_ID)).toBe(
        true
      )
      expect(enterCount(write)).toBe(0)

      // Hand mailbox M over to PTY B while PTY A remains blocked (not taking input).
      db.runBindings.bindRun({
        runId: run.id,
        coordinatorHandle: SECOND_TERMINAL_HANDLE,
        coordinatorPaneKey: SECOND_PANE_KEY
      })

      // Direct delivery on PTY B immediately releases PTY A's stale deferred flight/watermark and stages on PTY B.
      runtime.parts.mail.deliverPendingMessagesForHandle(mailbox)
      await vi.advanceTimersByTimeAsync(100)

      expect(runtime.parts.mail.orchestrationMailboxPointerDelivery.hasDeferredEnter(PTY_ID)).toBe(
        false
      )
      expect(
        write.mock.calls.filter(
          ([id, payload]) => id === SECOND_PTY_ID && isMailboxPointer(payload)
        )
      ).toHaveLength(1)
      expect(
        runtime.parts.mail.orchestrationMailboxPointerDelivery['state'].hasActiveWatermark(mailbox)
      ).toBe(true)

      // Retiring PTY A or attempting a stale watermark clear for PTY A must NOT clear PTY B's active watermark.
      const state = runtime.parts.mail.orchestrationMailboxPointerDelivery['state']
      expect(state.clearWatermark(mailbox, message.sequence, PTY_ID)).toBe(false)
      runtime.parts.mail.orchestrationMailboxPointerDelivery.retirePty(PTY_ID)
      expect(state.hasActiveWatermark(mailbox)).toBe(true)

      // PTY B submits Enter cleanly; PTY A never receives Enter.
      await vi.advanceTimersByTimeAsync(4_000)
      expect(
        write.mock.calls.filter(([id, payload]) => id === SECOND_PTY_ID && payload === '\r')
      ).toHaveLength(1)
      expect(
        write.mock.calls.filter(([id, payload]) => id === PTY_ID && payload === '\r')
      ).toHaveLength(0)
      expect(db.inbox.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
    } finally {
      db.close()
    }
  })
})
