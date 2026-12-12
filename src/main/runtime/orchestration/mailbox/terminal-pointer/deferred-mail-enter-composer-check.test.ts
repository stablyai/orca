import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { settledWriteStub } from '../../../../providers/testing/settled-pty-write-stub'
import type { PtyProviderBufferSnapshot } from '../../../../providers/pty/provider-contract'
import { MAILBOX_POINTER_WRITE_ATTEMPTED } from '../../db/messages/mailbox-pointer-enter-state'
import { verifyDeferredPointerOnProviderScreen } from '../../../terminal/input/agent-composer-draft-reader'
import { TerminalKittyKeyboardModeTracker } from '../../../../../shared/terminal/protocol/input-modes/terminal-kitty-keyboard-mode-tracker'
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

function claudeComposer(text = '', title = '✳ Claude Code'): string {
  const first = text ? `❯ ${text}` : '❯ '
  return `\x1b[H\x1b[2J\x1b]0;${title}\x07\x1b[21;1H${RULE}\r\n${first}\r\n${RULE}\x1b[22;${first.length + 1}H`
}

function codexComposer(text = '', title = 'Codex done'): string {
  return `\x1b[H\x1b[2J\x1b]0;${title}\x07\x1b[21;1H\x1b[1m›\x1b[0m ${text}\x1b7\r\n\r\n  gpt-5.4 high · ~/repo\x1b8`
}

function enterCount(write: ReturnType<typeof vi.fn>): number {
  return write.mock.calls.filter(([, payload]) => payload === '\r').length
}

function stagedPointerText(write: ReturnType<typeof vi.fn>): string {
  const call = write.mock.calls.find(([, payload]) => isMailboxPointer(payload))
  return String(call?.[1] ?? '').trim()
}

describe('Deferred mail Enter composer ownership verification (STA-23136)', () => {
  it('requires the complete notice on a reattached OMP screen before resuming Enter', () => {
    const first = 'You have 1 orchestration message. Run'
    const last = '`orca orchestration check --run run_123 --terminal term_456`.'
    const check = (lines: string[]) =>
      verifyDeferredPointerOnProviderScreen(
        { lines, isAlternateScreen: false },
        `${first} ${last}`,
        'omp',
        false
      )
    const wrapped = ['╰─', `   ${first}`, `   ${last}`]
    expect(check(wrapped)).toBe('matched')
    expect(check(['╰─', `   ${last}`])).toBe('missing')
    expect(check([...wrapped, '   my draft'])).toBe('missing')
    expect(check([' π > Proof'])).toBe('unreadable')
  })

  it('keeps mail unread while OMP holds user text before or after the notice is pasted', async () => {
    vi.useFakeTimers()
    const db = createDatabase('orca-omp-mail-draft-')
    const { runtime, write } = await createRuntime(db, {
      launchAgent: 'omp',
      foregroundProcess: 'omp',
      size: { cols: 100, rows: 30 }
    })
    let seq = 0
    const paint = async (body: string) => {
      runtime.onPtyData(
        PTY_ID,
        `\x1b[H\x1b[2J\x1b]0;π > demo\x07 π > Proof ─────\r\n╰─ ${body}`,
        ++seq
      )
      await runtime.serializeMainTerminalBuffer(PTY_ID)
    }
    try {
      await runtime.listTerminals()
      const run = createBoundRun(db, 'OMP draft')
      runtime.terminalRunFacts.recordInput(PTY_ID, 'driving', 'hello')
      await paint('hello')
      await vi.advanceTimersByTimeAsync(11 * 60_000)
      expect(runtime.readTerminalMailHold(`run:${run.id}`)).toEqual({ kind: 'draft' })

      await paint(`\x1b7${' '.repeat(69)}⇧⇥ to change thinking effort\x1b8`)
      await vi.advanceTimersByTimeAsync(4_000)
      expect(runtime.readTerminalMailHold(`run:${run.id}`)).toBeNull()
      const message = insertDirectRunMessage(db, run.id, 'Do not submit user text')
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(100)
      expect(db.getMessageById(message.id)?.pointer_enter_pending).toBe(
        MAILBOX_POINTER_WRITE_ATTEMPTED
      )
      const notice = stagedPointerText(write).replace(' --terminal', '\r\n   --terminal')
      runtime.terminalRunFacts.recordInput(PTY_ID, 'driving', 'my words')
      await paint(`\r\n   ${notice}\x1b7\r\n   my words\x1b8`)
      await vi.advanceTimersByTimeAsync(8_000)
      expect(db.getMessageById(message.id)).toMatchObject({
        delivered_at: null,
        pointer_enter_pending: 0
      })
      expect(runtime.readTerminalMailHold(`run:${run.id}`)).toEqual({ kind: 'draft' })
    } finally {
      db.close()
    }
  })

  it('uses the latest OMP draft when a busy reattached pane redraws during every capture', async () => {
    vi.useFakeTimers()
    const db = createDatabase('orca-omp-redraw-')
    const size = { cols: 100, rows: 30 }
    const { runtime } = await createRuntime(db, {
      launchAgent: 'omp',
      foregroundProcess: 'omp',
      size
    })
    const frame = '\x1b[H\x1b[2J\x1b]0;π : demo\x07  ⎋ Working…\r\n ⠋ 2s > Proof\r\n╰─ '
    let draft = 'my draft'
    let screen = frame
    try {
      await runtime.listTerminals()
      runtime.onPtyData(PTY_ID, screen, Date.now())
      runtime.terminalRunFacts.recordInput(PTY_ID, 'driving', draft)
      await vi.advanceTimersByTimeAsync(4_000)
      const run = createBoundRun(db, 'Busy OMP')
      runtime['providerSnapshotPreferredPtys'].add(PTY_ID)
      runtime['ptyController']!.serializeProviderBuffer = async () => {
        const seq = runtime.getPtyOutputSequence(PTY_ID)
        const data = screen
        screen = frame + draft
        runtime.onPtyData(PTY_ID, screen, Date.now())
        return { data, seq, ...size, source: 'headless', alternateScreen: false }
      }

      const message = insertDirectRunMessage(db, run.id, 'Steer the busy turn')
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(4_000)
      expect(runtime.readTerminalMailHold(`run:${run.id}`)).toEqual({ kind: 'draft' })
      expect(db.getMessageById(message.id)).toMatchObject({
        delivered_at: null,
        pointer_enter_pending: 0
      })

      draft = ''
      runtime.onPtyData(PTY_ID, '\x1b]0;π : demo\x07', Date.now())
      await vi.advanceTimersByTimeAsync(6_000)
      expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
    } finally {
      db.close()
    }
  })

  it('never submits a paused user draft on deferred agy Enter resume and delivers once the draft clears', async () => {
    vi.useFakeTimers()
    const db = createDatabase('orca-agy-deferred-user-draft-')
    const { runtime, write } = await createRuntime(db, {
      launchAgent: 'antigravity',
      foregroundProcess: 'agy',
      size: { cols: 120, rows: 40 }
    })
    try {
      await runtime.listTerminals()
      let seq = 1
      runtime.onPtyData(PTY_ID, agyComposer(), seq)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)

      const run = createBoundRun(db, 'Deferred agy Enter vs paused user draft')
      const message = insertDirectRunMessage(db, run.id, 'Do not submit user draft')
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(100)

      expect(pointerCount(write)).toBe(1)
      expect(enterCount(write)).toBe(0)

      // Open a permission prompt before Enter fires so the flight defers.
      runtime.onPtyData(PTY_ID, promptFrame(), ++seq)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(enterCount(write)).toBe(0)

      // Prompt clears and the user replaces the composer with their own draft, then pauses > 1.5 s.
      runtime.terminalRunFacts.recordInput(PTY_ID, 'driving', 'please refactor auth')
      runtime.onPtyData(PTY_ID, agyComposer('please refactor auth'), ++seq)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(10_000)

      expect(pointerCount(write)).toBe(1)
      expect(enterCount(write)).toBe(0)
      expect(db.getMessageById(message.id)).toMatchObject({
        delivered_at: null,
        pointer_enter_pending: 0
      })
      expect(runtime['orchestrationMailboxPointerDelivery'].hasDeferredEnter(PTY_ID)).toBe(false)
      expect(runtime.readTerminalMailHold(`run:${run.id}`)).toEqual({ kind: 'draft' })

      // Once the user submits/clears their draft, the armed recheck stages and submits the unread mail cleanly.
      write.mockImplementation((_ptyId: string, data: string) => {
        if (isMailboxPointer(data)) {
          runtime.onPtyData(PTY_ID, agyComposer(data.trim()), ++seq)
        } else if (data === '\r') {
          runtime.onPtyData(PTY_ID, agyComposer(), ++seq)
        }
        return true
      })
      runtime.onPtyData(PTY_ID, agyComposer(), ++seq)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)

      expect(pointerCount(write)).toBe(2)
      expect(enterCount(write)).toBe(1)
      expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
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
      await runtime.listTerminals()
      let seq = 1
      runtime.onPtyData(PTY_ID, agyComposer(), seq)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)

      const run = createBoundRun(db, 'Deferred agy Enter cleared composer')
      const message = insertDirectRunMessage(db, run.id, 'Notice wiped by prompt')
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(100)

      expect(pointerCount(write)).toBe(1)
      expect(enterCount(write)).toBe(0)

      runtime.onPtyData(PTY_ID, promptFrame(), ++seq)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(enterCount(write)).toBe(0)

      // Prompt clears to an EMPTY composer (staged pointer was lost).
      runtime.onPtyData(PTY_ID, agyComposer(), ++seq)
      await runtime.serializeMainTerminalBuffer(PTY_ID)

      // The 2 s recheck must NOT press Enter or stamp delivered_at for flight #1; instead it
      // releases its claim and redrives a fresh pointer into the clean composer before any Enter.
      await vi.advanceTimersByTimeAsync(1_500)
      expect(enterCount(write)).toBe(0)
      expect(pointerCount(write)).toBe(2)
      expect(db.getMessageById(message.id)?.delivered_at).toBeNull()

      // The freshly re-staged pointer then submits cleanly 500 ms later (sequence: [PTR, PTR, ENTER]).
      await vi.advanceTimersByTimeAsync(3_000)
      expect(pointerCount(write)).toBe(2)
      expect(enterCount(write)).toBe(1)
      expect(write.mock.calls.map(([, payload]) => (payload === '\r' ? 'ENTER' : 'PTR'))).toEqual([
        'PTR',
        'PTR',
        'ENTER'
      ])
      expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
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
      await runtime.listTerminals()
      let seq = 1
      runtime.onPtyData(PTY_ID, agyComposer(), seq)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)

      const run = createBoundRun(db, 'Deferred agy Enter cleared after read')
      const message = insertDirectRunMessage(db, run.id, 'Already checked')
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(100)

      expect(pointerCount(write)).toBe(1)
      expect(enterCount(write)).toBe(0)

      runtime.onPtyData(PTY_ID, promptFrame(), ++seq)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(enterCount(write)).toBe(0)

      db.markAsRead([message.id], { kind: 'terminal', handle: TERMINAL_HANDLE })
      runtime.onPtyData(PTY_ID, agyComposer(), ++seq)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(6_000)

      expect(pointerCount(write)).toBe(1)
      expect(enterCount(write)).toBe(0)
      expect(db.getMessageById(message.id)).toMatchObject({
        read: 1,
        delivered_at: null,
        pointer_enter_pending: 0
      })
    } finally {
      db.close()
    }
  })

  it('submits a deferred agy Enter when the staged pointer wraps across multiple rows on a narrow pane', async () => {
    vi.useFakeTimers()
    const db = createDatabase('orca-agy-deferred-narrow-wrap-')
    const { runtime, write } = await createRuntime(db, {
      launchAgent: 'antigravity',
      foregroundProcess: 'agy',
      size: { cols: 40, rows: 24 }
    })
    try {
      await runtime.listTerminals()
      const narrowRule = '─'.repeat(40)
      const paintNarrow = (lines: readonly string[]) => {
        const body = lines.join('\r\n')
        const cursorRow = 15 + lines.length
        const cursorCol = (lines.at(-1)?.length ?? 0) + 1
        return `\x1b[H\x1b[2J\x1b]0;agy\x07\x1b[15;1H${narrowRule}\r\n${body}\r\n${narrowRule}\r\n? for shortcuts\x1b[${cursorRow};${cursorCol}H`
      }
      let seq = 1
      runtime.onPtyData(PTY_ID, paintNarrow(['>']), seq)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)

      const run = createBoundRun(db, 'Deferred narrow wrapped agy pointer')
      const message = insertDirectRunMessage(db, run.id, 'Wrapped pointer')
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(100)

      const staged = stagedPointerText(write)
      expect(pointerCount(write)).toBe(1)
      expect(enterCount(write)).toBe(0)

      runtime.onPtyData(PTY_ID, promptFrame(), ++seq)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(enterCount(write)).toBe(0)

      const wrappedRows = [
        `> ${staged.slice(0, 34)}`,
        `  ${staged.slice(34, 68)}`,
        `  ${staged.slice(68)}`
      ]
      write.mockImplementation((_ptyId: string, data: string) => {
        if (data === '\r') {
          runtime.onPtyData(PTY_ID, paintNarrow(['>']), ++seq)
        }
        return true
      })
      runtime.onPtyData(PTY_ID, paintNarrow(wrappedRows), ++seq)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)

      expect(pointerCount(write)).toBe(1)
      expect(enterCount(write)).toBe(1)
      expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
    } finally {
      db.close()
    }
  })

  it('never submits a paused user draft on Claude neutral-live or Codex deferred Enter resume', async () => {
    for (const agent of ['claude', 'codex'] as const) {
      vi.useFakeTimers()
      const db = createDatabase(`orca-deferred-draft-${agent}-`)
      const { runtime, write } = await createRuntime(db, {
        launchAgent: agent,
        foregroundProcess: agent,
        size: { cols: 120, rows: 40 }
      })
      const paint = (text = '') => (agent === 'claude' ? claudeComposer(text) : codexComposer(text))
      try {
        await runtime.listTerminals()
        let seq = 1
        runtime.onPtyData(PTY_ID, paint(), seq)
        await runtime.serializeMainTerminalBuffer(PTY_ID)
        await vi.advanceTimersByTimeAsync(4_000)

        const run = createBoundRun(db, `Deferred ${agent} user draft`)
        const message = insertDirectRunMessage(db, run.id, 'Hold over user draft')
        runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
        await vi.advanceTimersByTimeAsync(100)

        expect(pointerCount(write)).toBe(1)
        expect(enterCount(write)).toBe(0)

        const pty = runtime['ptysById'].get(PTY_ID)!
        pty.lastAgentStatus = null
        pty.lastAgentStatusObservedLive = true
        await vi.advanceTimersByTimeAsync(1_000)
        expect(enterCount(write)).toBe(0)

        runtime.terminalRunFacts.recordInput(PTY_ID, 'driving', 'user draft words')
        runtime.onPtyData(PTY_ID, paint('user draft words'), ++seq)
        await runtime.serializeMainTerminalBuffer(PTY_ID)
        await vi.advanceTimersByTimeAsync(2_000)
        pty.lastAgentStatus = 'idle'
        await vi.advanceTimersByTimeAsync(10_000)

        expect(pointerCount(write)).toBe(1)
        expect(enterCount(write)).toBe(0)
        expect(db.getMessageById(message.id)).toMatchObject({
          delivered_at: null,
          pointer_enter_pending: 0
        })
        expect(runtime.readTerminalMailHold(`run:${run.id}`)).toEqual({ kind: 'draft' })
      } finally {
        db.close()
      }
    }
  })

  it('fails closed on deferred Enter when synchronized output leaves the screen unreadable, then submits once settled', async () => {
    vi.useFakeTimers()
    const db = createDatabase('orca-deferred-unreadable-sync-')
    const { runtime, write } = await createRuntime(db, {
      launchAgent: 'codex',
      foregroundProcess: 'codex',
      size: { cols: 120, rows: 40 }
    })
    try {
      await runtime.listTerminals()
      let seq = 1
      write.mockImplementation((_ptyId: string, data: string) => {
        if (isMailboxPointer(data)) {
          runtime.onPtyData(PTY_ID, codexComposer(data.trim()), ++seq)
        } else if (data === '\r') {
          runtime.onPtyData(PTY_ID, codexComposer(''), ++seq)
        }
        return true
      })
      runtime.onPtyData(PTY_ID, codexComposer(), seq)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)

      const run = createBoundRun(db, 'Deferred Codex unreadable sync frame')
      const message = insertDirectRunMessage(db, run.id, 'Wait for frame end')
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(100)

      expect(pointerCount(write)).toBe(1)
      expect(enterCount(write)).toBe(0)

      const pty = runtime['ptysById'].get(PTY_ID)!
      pty.lastAgentStatus = null
      pty.lastAgentStatusObservedLive = true
      await vi.advanceTimersByTimeAsync(1_000)
      runtime.onPtyData(PTY_ID, '\x1b[?2026h', ++seq)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      pty.lastAgentStatus = 'idle'
      await vi.advanceTimersByTimeAsync(6_000)

      expect(pointerCount(write)).toBe(1)
      expect(enterCount(write)).toBe(0)
      expect(db.getMessageById(message.id)?.delivered_at).toBeNull()
      expect(runtime['orchestrationMailboxPointerDelivery'].hasDeferredEnter(PTY_ID)).toBe(true)

      runtime.onPtyData(PTY_ID, '\x1b[?2026l', ++seq)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(6_000)

      expect(pointerCount(write)).toBe(1)
      expect(enterCount(write)).toBe(1)
      expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
    } finally {
      db.close()
    }
  })

  it('never submits or overwrites a user draft on a reattached provider-preferred agy pane', async () => {
    vi.useFakeTimers()
    const db = createDatabase('orca-agy-provider-deferred-draft-')
    const { runtime, write } = await createRuntime(db, {
      launchAgent: 'antigravity',
      foregroundProcess: 'agy',
      size: { cols: 120, rows: 40 }
    })
    let providerSnapshot: PtyProviderBufferSnapshot | null = null
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test write mock matches PtyController.write.
    const rawWrite = write as unknown as (ptyId: string, data: string) => boolean
    runtime.setPtyController({
      write: rawWrite,
      writeWithSettlement: settledWriteStub(rawWrite),
      kill: vi.fn(),
      getForegroundProcess: async () => 'agy',
      getSize: () => ({ cols: 120, rows: 40 }),
      requestRepaint: async () => true,
      serializeProviderBuffer: vi.fn(async () => providerSnapshot)
    })
    try {
      await runtime.listTerminals()
      const outputSeq = runtime.onPtyData(PTY_ID, agyComposer(), 1)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)

      const primaryTracker = new TerminalKittyKeyboardModeTracker()
      primaryTracker.scan('\x1b[?1049l')
      runtime['providerSnapshotPreferredPtys'].add(PTY_ID)
      runtime['providerModeTrackersByPtyId'].set(PTY_ID, primaryTracker)
      providerSnapshot = {
        data: '',
        cols: 120,
        rows: 40,
        seq: outputSeq,
        source: 'headless',
        alternateScreen: false,
        visibleProjection: { lines: [RULE, '>', RULE, '? for shortcuts'] }
      }
      runtime['providerVisibleStateByPtyId'].delete(PTY_ID)

      const run = createBoundRun(db, 'Reattached provider agy user draft')
      const message = insertDirectRunMessage(db, run.id, 'Do not submit provider draft')
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(100)
      expect(pointerCount(write)).toBe(1)
      expect(enterCount(write)).toBe(0)

      providerSnapshot = null
      runtime['providerVisibleStateByPtyId'].delete(PTY_ID)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(enterCount(write)).toBe(0)

      runtime.terminalRunFacts.recordInput(PTY_ID, 'driving', 'my reattached draft')
      await vi.advanceTimersByTimeAsync(2_000)
      providerSnapshot = {
        data: '',
        cols: 120,
        rows: 40,
        seq: outputSeq,
        source: 'headless',
        alternateScreen: false,
        visibleProjection: { lines: [RULE, '> my reattached draft', RULE, '? for shortcuts'] }
      }
      runtime['providerVisibleStateByPtyId'].delete(PTY_ID)
      runtime['providerVisibleRetryAtByPtyId'].delete(PTY_ID)
      await vi.advanceTimersByTimeAsync(8_000)

      expect(pointerCount(write)).toBe(1)
      expect(enterCount(write)).toBe(0)
      expect(db.getMessageById(message.id)).toMatchObject({
        delivered_at: null,
        pointer_enter_pending: 0
      })
      expect(runtime.readTerminalMailHold(`run:${run.id}`)).toEqual({ kind: 'draft' })
    } finally {
      db.close()
    }
  })

  it('does not double-stage a pointer on an unrecognised composer (cursor) after neutral-live deferral', async () => {
    vi.useFakeTimers()
    const db = createDatabase('orca-deferred-unrecognised-composer-')
    const { runtime, write } = await createRuntime(db, {
      launchAgent: 'cursor',
      foregroundProcess: 'cursor-agent',
      size: { cols: 120, rows: 40 }
    })
    try {
      await runtime.listTerminals()
      runtime.onPtyData(PTY_ID, '\x1b[H\x1b[2J\x1b]0;✳ Cursor\x07\x1b[21;1H│ > ', 1)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)

      const run = createBoundRun(db, 'Deferred unrecognised composer')
      const message = insertDirectRunMessage(db, run.id, 'Single pointer only')
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(100)

      const pty = runtime['ptysById'].get(PTY_ID)!
      pty.lastAgentStatus = null
      pty.lastAgentStatusObservedLive = true
      await vi.advanceTimersByTimeAsync(1_000)
      expect(enterCount(write)).toBe(0)

      pty.lastAgentStatus = 'idle'
      await vi.advanceTimersByTimeAsync(4_000)

      expect(write.mock.calls.map(([, payload]) => (payload === '\r' ? 'ENTER' : 'PTR'))).toEqual([
        'PTR',
        'ENTER'
      ])
      expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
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
      await runtime.listTerminals()
      let seq = 1
      runtime.onPtyData(PTY_ID, agyComposer(), seq)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)

      const run = createBoundRun(db, 'Typing lands during pre-Enter catch-up')
      const message = insertDirectRunMessage(db, run.id, 'Hold on mid-await keystroke')
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(100)
      const staged = stagedPointerText(write)

      runtime.onPtyData(PTY_ID, promptFrame(), ++seq)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(enterCount(write)).toBe(0)

      // Inject a live keystroke while preparePtyScreenBeforeEnter is awaiting catch-up on the next resume.
      let injectedKeystroke = false
      const originalPrepare = runtime['preparePtyScreenBeforeEnter'].bind(runtime)
      vi.spyOn(Object.getPrototypeOf(runtime), 'preparePtyScreenBeforeEnter').mockImplementation(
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
            runtime.terminalRunFacts.recordInput(targetPtyId, 'driving', 'x')
          }
        }
      )

      runtime.onPtyData(PTY_ID, agyComposer(staged), ++seq)
      await runtime.serializeMainTerminalBuffer(PTY_ID)

      // First deferred resume sees the mid-await keystroke and re-defers instead of pressing Enter.
      await vi.advanceTimersByTimeAsync(1_600)
      expect(injectedKeystroke).toBe(true)
      expect(enterCount(write)).toBe(0)
      expect(db.getMessageById(message.id)?.delivered_at).toBeNull()
      expect(runtime['orchestrationMailboxPointerDelivery'].hasDeferredEnter(PTY_ID)).toBe(true)
    } finally {
      db.close()
    }
  })

  it('bounds unreadable deferred-Enter retries on a stuck synchronized-output screen without pressing Enter or stamping delivered_at', async () => {
    vi.useFakeTimers()
    const db = createDatabase('orca-deferred-unreadable-cap-')
    const { runtime, write } = await createRuntime(db, {
      launchAgent: 'codex',
      foregroundProcess: 'codex',
      size: { cols: 120, rows: 40 }
    })
    try {
      await runtime.listTerminals()
      let seq = 1
      runtime.onPtyData(PTY_ID, codexComposer(), seq)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)

      const run = createBoundRun(db, 'Permanently stuck sync output')
      const message = insertDirectRunMessage(db, run.id, 'Bound unreadable retries')
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(100)

      const pty = runtime['ptysById'].get(PTY_ID)!
      pty.lastAgentStatus = null
      pty.lastAgentStatusObservedLive = true
      await vi.advanceTimersByTimeAsync(1_000)
      runtime.onPtyData(PTY_ID, '\x1b[?2026h', ++seq)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      pty.lastAgentStatus = 'idle'

      // New mail arrives while the deferred flight is stuck in unreadable retries, parking the same
      // mailbox behind it; hitting the cap must NOT drain-restage a second pointer into the stuck pane.
      insertDirectRunMessage(db, run.id, 'Parked while unreadable')
      runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)

      // Advance past 15 * 2 s bounded unreadable resumes: flight must release cleanly without Enter,
      // without delivered_at, and without leaving a permanent polling timer behind.
      await vi.advanceTimersByTimeAsync(35_000)
      expect(pointerCount(write)).toBe(1)
      expect(enterCount(write)).toBe(0)
      expect(db.getMessageById(message.id)).toMatchObject({
        delivered_at: null,
        pointer_enter_pending: 0
      })
      expect(runtime['orchestrationMailboxPointerDelivery'].hasDeferredEnter(PTY_ID)).toBe(false)
      expect(runtime['deliveryRecheckTimersByPtyId'].has(PTY_ID)).toBe(false)
    } finally {
      db.close()
    }
  })
})
