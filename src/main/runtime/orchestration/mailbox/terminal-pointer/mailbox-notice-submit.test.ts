import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import {
  createBoundRun,
  createDatabase,
  createRuntime,
  driveToLiveIdle,
  insertDirectRunMessage,
  isMailboxPointer,
  PANE_KEY,
  pointerCount,
  PTY_ID,
  temporaryDirectories,
  TERMINAL_HANDLE
} from './orchestration-mailbox-notification-test-harness'
import { reportHeldMailNotice } from '../../workers/turn-stops/held-mail-notice-report'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => tmpdir()), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: vi.fn(() => null) }
}))
vi.mock('../../workers/turn-stops/held-mail-notice-report', () => ({
  reportHeldMailNotice: vi.fn(async () => {})
}))

afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

/** An idle Codex that echoes a typed notice into its composer (plus `userText`) and empties the
 *  composer on the `takesEnter`th Enter; Windows Codex can keep earlier Enters as newlines. */
async function deliverToCodex(options: {
  takesEnter: number
  /** The screen can't be read once the notice is typed. */
  unreadable?: true
  userText?: string
  /** Mail that arrives while the first notice's Enter is checked, and after. */
  moreMail?: true
  /** The writes a full disk refuses for 40 s, as a trigger's event. */
  refusedWrites?: string
  /** A turn begins and ends in those 40 s. */
  worksMeanwhile?: true
  /** The user deletes the notice in those 40 s. */
  clearsMeanwhile?: true
}) {
  vi.useFakeTimers()
  const db = createDatabase('orca-notice-submit-')
  const { runtime, write } = await createRuntime(db)
  // Orca started this process, so its own typed notice is not a person's draft.
  runtime.parts.records.terminalRunFacts.recordSpawnCommit({
    id: PTY_ID,
    incarnationId: 'mailbox-incarnation'
  })
  const paint = (draft: string) =>
    runtime.parts.ingestion.onPtyData(
      PTY_ID,
      `\x1b[H\x1b[2J\x1b[1m›\x1b[0m ${draft}\x1b7\r\n\r\n  gpt-5.4 high · ~/repo\x1b8`,
      Date.now()
    )
  let enters = 0
  let unreadable: { mockRestore: () => void } | undefined
  write.mockImplementation((_ptyId: string, data: string) => {
    if (isMailboxPointer(data)) {
      paint(`${data.trim()}${options.userText ?? ''}`)
    } else if (data === '\r' && ++enters === options.takesEnter) {
      paint('')
    }
    return true
  })
  try {
    await driveToLiveIdle(runtime)
    if (options.unreadable) {
      unreadable = vi
        .spyOn(runtime.parts.screens.terminalScreens, 'readForWait')
        .mockResolvedValue(null)
    }
    const run = createBoundRun(db, 'Notice submit')
    insertDirectRunMessage(db, run.id, 'Mail')
    if (options.refusedWrites) {
      db.db.exec(`CREATE TRIGGER full_disk BEFORE ${options.refusedWrites}
        BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END;`)
    }
    runtime.parts.mail.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    if (options.refusedWrites) {
      await vi.advanceTimersByTimeAsync(20_000)
      if (options.worksMeanwhile) {
        // An error on the way of terminal output would end Orca.
        runtime.parts.ingestion.onPtyData(PTY_ID, '\x1b]0;Codex working\x07', Date.now())
        await driveToLiveIdle(runtime)
      }
      if (options.clearsMeanwhile) {
        paint('')
      }
      await vi.advanceTimersByTimeAsync(20_000)
      db.db.exec('DROP TRIGGER full_disk')
      await vi.advanceTimersByTimeAsync(30_000)
    }
    if (options.moreMail) {
      await vi.advanceTimersByTimeAsync(1_000)
      insertDirectRunMessage(db, run.id, 'Mid-flight mail')
      runtime.parts.mail.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(10_000)
      insertDirectRunMessage(db, run.id, 'Later mail')
      runtime.parts.mail.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    }
    await vi.advanceTimersByTimeAsync(10_000)
    return {
      pointers: pointerCount(write),
      enters,
      reported: vi.mocked(reportHeldMailNotice).mock.calls.length
    }
  } finally {
    unreadable?.mockRestore()
    db.close()
  }
}

it('presses Enter once more while the composer still holds exactly the notice', async () => {
  expect(await deliverToCodex({ takesEnter: 2 })).toEqual({ pointers: 1, enters: 2, reported: 0 })
})

it('never presses Enter over text that is not exactly the notice', async () => {
  expect(await deliverToCodex({ takesEnter: 0, userText: ' and my own words' })).toEqual({
    pointers: 1,
    enters: 1,
    reported: 0
  })
})

const NOTICE_STEP = 'UPDATE OF pointer_enter_pending ON messages WHEN NEW.pointer_enter_pending IN'
it.each([
  ['hand the mail to its Run', { refusedWrites: 'UPDATE OF to_handle ON messages' }],
  ['reserve the notice', { refusedWrites: `${NOTICE_STEP} (1, 0)` }],
  ['type it', { refusedWrites: `${NOTICE_STEP} (2, 0)` }],
  ['press Enter', { refusedWrites: `${NOTICE_STEP} (3, 0)` }],
  ['settle it', { refusedWrites: `${NOTICE_STEP} (0)`, worksMeanwhile: true as const }]
])('types and submits one notice though a full disk refused to %s', async (_step, full) => {
  expect(await deliverToCodex({ takesEnter: 1, ...full })).toEqual({
    pointers: 1,
    enters: 1,
    reported: 0
  })
})

it('types a notice again that the user deleted while a full disk kept it from its Enter', async () => {
  const refusedWrites = `${NOTICE_STEP} (3, 0)`
  expect(await deliverToCodex({ takesEnter: 1, refusedWrites, clearsMeanwhile: true })).toEqual({
    pointers: 2,
    enters: 1,
    reported: 0
  })
})

it('does not press Enter over text typed on an unrecognized prompt while a full disk held Enter, but still submits after a question answer', async () => {
  for (const mode of ['draft', 'question'] as const) {
    vi.useFakeTimers()
    const db = createDatabase(`orca-notice-full-disk-${mode}-`)
    let hookRows: AgentStatusIpcPayload[] = []
    const { runtime, write } = await createRuntime(db, {
      launchAgent: 'droid',
      foregroundProcess: 'droid',
      size: { cols: 200, rows: 40 },
      getAgentStatusSnapshot: () => hookRows,
      foregroundObservation: { foregroundKind: 'non-shell', processName: 'droid' }
    })
    const facts = runtime.parts.records.terminalRunFacts
    facts.recordSpawnCommit({ id: PTY_ID, incarnationId: 'mailbox-incarnation' })
    const sent: string[] = []
    let box = ''
    const paint = (text: string) => {
      box = text
      runtime.parts.ingestion.onPtyData(
        PTY_ID,
        `\x1b[H\x1b[2J\x1b[21;1H| > ${text}\x1b[22;${text.length + 5}H`,
        Date.now()
      )
    }
    const setStatus = (state: 'working' | 'waiting' | 'done') => {
      if (state !== 'waiting') {
        runtime.parts.ingestion.onPtyData(
          PTY_ID,
          `\x1b]0;droid ${state === 'done' ? 'ready' : 'working'}\x07`,
          Date.now()
        )
      }
      hookRows = [
        {
          paneKey: PANE_KEY,
          terminalHandle: TERMINAL_HANDLE,
          connectionId: null,
          agentType: 'droid',
          state,
          prompt: '',
          receivedAt: Date.now(),
          stateStartedAt: Date.now()
        }
      ]
    }
    write.mockImplementation((_ptyId: string, data: string) => {
      if (isMailboxPointer(data)) {
        paint(box + data)
      } else if (data === '\r') {
        sent.push(box)
        paint('')
      }
      return true
    })
    try {
      await runtime.parts.queries.listTerminals()
      paint('')
      setStatus('done')
      await vi.advanceTimersByTimeAsync(4_000)

      db.db.exec(`CREATE TRIGGER full_disk BEFORE ${NOTICE_STEP} (3, 0)
        BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END;`)
      const run = createBoundRun(db, `Full disk ${mode}`)
      const message = insertDirectRunMessage(db, run.id, 'Mail')
      runtime.parts.mail.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(5_000)
      expect(pointerCount(write)).toBe(1)

      if (mode === 'draft') {
        facts.recordInput(PTY_ID, 'driving', 'please do not deploy unless')
        paint('please do not deploy unless')
      } else {
        setStatus('waiting')
        await vi.advanceTimersByTimeAsync(3_000)
        facts.recordInput(PTY_ID, 'driving', '1')
        paint(box)
        await vi.advanceTimersByTimeAsync(500)
        setStatus('done')
      }
      await vi.advanceTimersByTimeAsync(5_000)
      db.db.exec('DROP TRIGGER full_disk')
      await vi.advanceTimersByTimeAsync(40_000)

      if (mode === 'draft') {
        expect(sent).toEqual([])
        expect(db.inbox.getMessageById(message.id)?.delivered_at).toBeNull()
        facts.recordInput(PTY_ID, 'driving', '\r')
        paint('')
        await vi.advanceTimersByTimeAsync(10_000)
        expect(pointerCount(write)).toBe(2)
        expect(sent).toHaveLength(1)
        expect(sent.some((s) => s.includes('please do not deploy unless'))).toBe(false)
        expect(db.inbox.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
      } else {
        expect(pointerCount(write)).toBe(1)
        expect(sent).toHaveLength(1)
        expect(db.inbox.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
      }
    } finally {
      db.close()
      vi.clearAllTimers()
      vi.useRealTimers()
    }
  }
})
