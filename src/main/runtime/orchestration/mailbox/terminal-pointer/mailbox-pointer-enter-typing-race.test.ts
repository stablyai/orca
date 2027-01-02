import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import {
  createBoundRun,
  createDatabase,
  createRuntime,
  insertDirectRunMessage,
  isMailboxPointer,
  PANE_KEY,
  pointerCount,
  PTY_ID,
  temporaryDirectories,
  TERMINAL_HANDLE
} from './orchestration-mailbox-notification-test-harness'

const host = vi.hoisted((): { platform: NodeJS.Platform } => ({ platform: 'darwin' }))

vi.mock('../../../terminal/input/pty-write-host-platform', () => ({
  resolvePtyWriteHostPlatform: () => host.platform
}))
vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => tmpdir()), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: vi.fn(() => null) }
}))

afterEach(() => {
  host.platform = 'darwin'
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const RULE = '─'.repeat(80)

type ComposerAgent = Extract<TuiAgent, 'claude' | 'codex' | 'antigravity' | 'opencode' | 'pi'>

function paintAgentComposer(agent: ComposerAgent, text = ''): string {
  if (agent === 'claude') {
    const line = text ? `❯ ${text}` : '❯ '
    return `\x1b[H\x1b[2J\x1b]0;✳ Claude Code\x07\x1b[21;1H${RULE}\r\n${line}\r\n${RULE}\x1b[22;${line.length + 1}H`
  }
  if (agent === 'codex') {
    return `\x1b[H\x1b[2J\x1b]0;Codex done\x07\x1b[21;1H\x1b[1m›\x1b[0m ${text}\x1b7\r\n\r\n  gpt-5.4 high · ~/repo\x1b8`
  }
  if (agent === 'antigravity') {
    const first = text ? `> ${text}` : '>'
    return `\x1b[H\x1b[2J\x1b]0;agy\x07\x1b[21;1H${RULE}\r\n${first}\r\n${RULE}\r\n? for shortcuts\x1b[22;${first.length + 1}H`
  }
  if (agent === 'opencode') {
    const body = text ? `┃ ${text}` : '┃ '
    return `\x1b[H\x1b[2J\x1b]0;opencode ready\x07\x1b[20;1H┃ \r\n${body}\r\n┃ \r\n┃ Build · model\x1b[21;${body.length + 1}H`
  }
  return `\x1b[H\x1b[2J\x1b]0;pi ready\x07\x1b[21;1H${RULE}\r\n${text}\r\n${RULE}\x1b[22;${text.length + 1}H`
}

function foregroundProcessFor(agent: ComposerAgent): string {
  return agent === 'antigravity' ? 'agy' : agent
}

function enterCount(write: ReturnType<typeof vi.fn>): number {
  return write.mock.calls.filter(([, payload]) => payload === '\r').length
}

function stagedPointerText(write: ReturnType<typeof vi.fn>): string {
  const call = write.mock.calls.find(([, payload]) => isMailboxPointer(payload))
  return String(call?.[1] ?? '').trim()
}

describe('Mailbox pointer initial-Enter typing race', () => {
  it('skips Enter at 500 ms when the user starts typing at 150 ms and delivers once the composer clears across all supported agents', async () => {
    for (const agent of ['claude', 'codex', 'antigravity', 'opencode', 'pi'] as const) {
      vi.useFakeTimers()
      const db = createDatabase(`orca-pointer-typing-race-${agent}-`)
      const { runtime, write } = await createRuntime(db, {
        launchAgent: agent,
        foregroundProcess: foregroundProcessFor(agent),
        size: { cols: 240, rows: 40 }
      })
      try {
        await runtime.parts.queries.listTerminals()
        write.mockImplementation((_ptyId: string, data: string) => {
          if (isMailboxPointer(data)) {
            runtime.parts.ingestion.onPtyData(
              PTY_ID,
              paintAgentComposer(agent, data.trim()),
              Date.now()
            )
          } else if (data === '\r') {
            runtime.parts.ingestion.onPtyData(PTY_ID, paintAgentComposer(agent, ''), Date.now())
          }
          return true
        })

        runtime.parts.ingestion.onPtyData(PTY_ID, paintAgentComposer(agent), Date.now())
        await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
        await vi.advanceTimersByTimeAsync(4_000)

        const run = createBoundRun(db, `Typing race ${agent}`)
        const message = insertDirectRunMessage(db, run.id, 'Incoming update')
        runtime.parts.mail.deliverPendingMessagesForHandle(TERMINAL_HANDLE)

        // Pointer is staged immediately into the empty composer; Enter is scheduled 500 ms later.
        await vi.advanceTimersByTimeAsync(150)
        expect(pointerCount(write)).toBe(1)
        expect(enterCount(write)).toBe(0)
        const staged = stagedPointerText(write)

        // User starts typing at t = 150 ms before Enter fires.
        const userText = 'hold on checking logs'
        runtime.parts.records.terminalRunFacts.recordInput(PTY_ID, 'driving', userText)
        runtime.parts.ingestion.onPtyData(
          PTY_ID,
          paintAgentComposer(agent, `${staged} ${userText}`),
          Date.now()
        )
        await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)

        // At t = 500 ms (and t = 600 ms), Enter must NOT fire on the user's text.
        await vi.advanceTimersByTimeAsync(450)
        expect(pointerCount(write)).toBe(1)
        expect(enterCount(write)).toBe(0)

        // Even after active typing expires and rechecks run, the modified composer stays unsubmitted
        // and no duplicate pointer is typed over it.
        await vi.advanceTimersByTimeAsync(10_000)
        expect(pointerCount(write)).toBe(1)
        expect(enterCount(write)).toBe(0)
        expect(db.inbox.getMessageById(message.id)).toMatchObject({
          delivered_at: null,
          pointer_enter_pending: 0
        })
        expect(runtime.parts.mail.readTerminalMailHold(`run:${run.id}`)).toEqual({ kind: 'draft' })

        // Once the user clears or submits their prompt, unread mail stages fresh and submits cleanly.
        runtime.parts.ingestion.onPtyData(PTY_ID, paintAgentComposer(agent, ''), Date.now())
        await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
        await vi.advanceTimersByTimeAsync(6_000)

        expect(pointerCount(write)).toBe(2)
        expect(enterCount(write)).toBe(1)
        expect(db.inbox.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
      } finally {
        db.close()
        vi.clearAllTimers()
        vi.useRealTimers()
      }
    }
  })

  function paintUnrecognizedComposer(text = ''): string {
    return `\x1b[H\x1b[2J\x1b]0;droid ready\x07\x1b[21;1H|${' '.repeat(78)}|\r\n| > ${text}\x1b[22;${text.length + 5}H`
  }

  it('holds mail on an unrecognized prompt when the person typed before the mail came, then delivers after Enter', async () => {
    vi.useFakeTimers()
    const db = createDatabase('orca-draft-before-mail-droid-')
    const { runtime, write } = await createRuntime(db, {
      launchAgent: 'droid',
      foregroundProcess: 'droid',
      size: { cols: 200, rows: 40 },
      foregroundObservation: { foregroundKind: 'non-shell', processName: 'droid' }
    })
    const facts = runtime.parts.records.terminalRunFacts
    facts.recordSpawnCommit({ id: PTY_ID, incarnationId: 'mailbox-incarnation' })
    const sent: string[] = []
    let box = ''
    const show = async (text: string) => {
      box = text
      runtime.parts.ingestion.onPtyData(PTY_ID, paintUnrecognizedComposer(text), Date.now())
      await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
    }
    write.mockImplementation((_ptyId: string, data: string) => {
      if (isMailboxPointer(data)) {
        box += data
        runtime.parts.ingestion.onPtyData(PTY_ID, paintUnrecognizedComposer(box.trim()), Date.now())
      } else if (data === '\r') {
        sent.push(box)
        box = ''
        runtime.parts.ingestion.onPtyData(PTY_ID, paintUnrecognizedComposer(''), Date.now())
      }
      return true
    })
    try {
      await runtime.parts.queries.listTerminals()
      await show('')
      await vi.advanceTimersByTimeAsync(4_000)

      facts.recordInput(PTY_ID, 'driving', 'please do not deploy unless')
      await show('please do not deploy unless')
      await vi.advanceTimersByTimeAsync(5_000)

      const run = createBoundRun(db, 'Draft before mail')
      const message = insertDirectRunMessage(db, run.id, 'Incoming update')
      runtime.parts.mail.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(15 * 60_000)

      expect(pointerCount(write)).toBe(0)
      expect(sent).toEqual([])
      expect(db.inbox.getMessageById(message.id)?.delivered_at).toBeNull()
      expect(runtime.parts.mail.readTerminalMailHold(`run:${run.id}`)).toEqual({ kind: 'draft' })

      facts.recordInput(PTY_ID, 'driving', '\r')
      await show('')
      await vi.advanceTimersByTimeAsync(10_000)

      expect(pointerCount(write)).toBe(1)
      expect(enterCount(write)).toBe(1)
      expect(sent.some((s) => s.includes('please do not deploy unless'))).toBe(false)
      expect(db.inbox.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
    } finally {
      db.close()
    }
  })

  it('releases a late Enter on an unrecognized prompt when the person typed over the notice', async () => {
    vi.useFakeTimers()
    const db = createDatabase('orca-late-enter-unrecognized-')
    const { runtime, write } = await createRuntime(db, {
      launchAgent: 'droid',
      foregroundProcess: 'droid',
      size: { cols: 200, rows: 40 },
      foregroundObservation: { foregroundKind: 'non-shell', processName: 'droid' }
    })
    const facts = runtime.parts.records.terminalRunFacts
    facts.recordSpawnCommit({ id: PTY_ID, incarnationId: 'mailbox-incarnation' })
    const sent: string[] = []
    let box = ''
    const show = async (text: string) => {
      box = text
      runtime.parts.ingestion.onPtyData(PTY_ID, paintUnrecognizedComposer(text), Date.now())
      await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
    }
    write.mockImplementation((_ptyId: string, data: string) => {
      if (isMailboxPointer(data)) {
        box += data
        runtime.parts.ingestion.onPtyData(PTY_ID, paintUnrecognizedComposer(box.trim()), Date.now())
      } else if (data === '\r') {
        sent.push(box)
        box = ''
        runtime.parts.ingestion.onPtyData(PTY_ID, paintUnrecognizedComposer(''), Date.now())
      }
      return true
    })
    try {
      await runtime.parts.queries.listTerminals()
      await show('')
      await vi.advanceTimersByTimeAsync(4_000)

      const run = createBoundRun(db, 'Late enter unrecognized')
      const message = insertDirectRunMessage(db, run.id, 'Incoming update')
      runtime.parts.mail.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(150)
      expect(pointerCount(write)).toBe(1)
      expect(enterCount(write)).toBe(0)

      facts.recordInput(PTY_ID, 'driving', 'please do not deploy unless')
      await show('please do not deploy unless')
      await vi.advanceTimersByTimeAsync(60_000)

      expect(enterCount(write)).toBe(0)
      expect(sent).toEqual([])
      expect(db.inbox.getMessageById(message.id)).toMatchObject({
        delivered_at: null,
        pointer_enter_pending: 0
      })
      expect(runtime.parts.mail.readTerminalMailHold(`run:${run.id}`)).toEqual({ kind: 'draft' })

      facts.recordInput(PTY_ID, 'driving', '\r')
      await show('')
      await vi.advanceTimersByTimeAsync(10_000)

      expect(pointerCount(write)).toBe(2)
      expect(enterCount(write)).toBe(1)
      expect(db.inbox.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
    } finally {
      db.close()
    }
  })

  it('holds mail while typed text is undrawn on a frozen screen and requests repaint for undrawn keys', async () => {
    vi.useFakeTimers()
    const db = createDatabase('orca-frozen-screen-draft-')
    const { runtime, write, requestRepaint } = await createRuntime(db, {
      launchAgent: 'claude',
      foregroundProcess: 'claude',
      size: { cols: 200, rows: 40 }
    })
    const facts = runtime.parts.records.terminalRunFacts
    facts.recordSpawnCommit({ id: PTY_ID, incarnationId: 'mailbox-incarnation' })
    let frozen = true
    requestRepaint.mockImplementation(async () => {
      if (!frozen) {
        runtime.parts.ingestion.onPtyData(PTY_ID, paintAgentComposer('claude', ''), Date.now())
      }
      return true
    })
    write.mockImplementation((_ptyId: string, data: string) => {
      if (isMailboxPointer(data)) {
        runtime.parts.ingestion.onPtyData(
          PTY_ID,
          paintAgentComposer('claude', data.trim()),
          Date.now()
        )
      } else if (data === '\r') {
        runtime.parts.ingestion.onPtyData(PTY_ID, paintAgentComposer('claude', ''), Date.now())
      }
      return true
    })
    try {
      await runtime.parts.queries.listTerminals()
      runtime.parts.ingestion.onPtyData(PTY_ID, paintAgentComposer('claude', ''), Date.now())
      await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)

      // Person types while the screen is frozen: no output arrives after the key.
      facts.recordInput(PTY_ID, 'driving', 'please do not deploy unless')
      await vi.advanceTimersByTimeAsync(5_000)

      const run = createBoundRun(db, 'Frozen screen')
      const message = insertDirectRunMessage(db, run.id, 'Incoming update')
      runtime.parts.mail.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(15 * 60_000)

      expect(pointerCount(write)).toBe(0)
      expect(requestRepaint).toHaveBeenCalled()
      expect(db.inbox.getMessageById(message.id)?.delivered_at).toBeNull()
      expect(runtime.parts.mail.readTerminalMailHold(`run:${run.id}`)).toEqual({ kind: 'draft' })

      // Once the screen repaints empty (e.g. after a key that drew nothing), mail delivers.
      frozen = false
      await vi.advanceTimersByTimeAsync(10_000)

      expect(pointerCount(write)).toBe(1)
      expect(enterCount(write)).toBe(1)
      expect(db.inbox.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
    } finally {
      db.close()
    }
  })

  it('never presses a second Enter after the person starts typing over a held notice', async () => {
    vi.useFakeTimers()
    const db = createDatabase('orca-second-enter-typing-')
    const { runtime, write } = await createRuntime(db, {
      launchAgent: 'claude',
      foregroundProcess: 'claude',
      size: { cols: 200, rows: 40 }
    })
    const facts = runtime.parts.records.terminalRunFacts
    facts.recordSpawnCommit({ id: PTY_ID, incarnationId: 'mailbox-incarnation' })
    let typed = false
    let entersAfterTyped = 0
    write.mockImplementation((_ptyId: string, data: string) => {
      if (isMailboxPointer(data)) {
        runtime.parts.ingestion.onPtyData(
          PTY_ID,
          paintAgentComposer('claude', data.trim()),
          Date.now()
        )
      } else if (data === '\r' && typed) {
        entersAfterTyped += 1
      }
      return true
    })
    try {
      await runtime.parts.queries.listTerminals()
      runtime.parts.ingestion.onPtyData(PTY_ID, paintAgentComposer('claude', ''), Date.now())
      await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)

      const run = createBoundRun(db, 'Second enter typing')
      insertDirectRunMessage(db, run.id, 'Incoming update')
      runtime.parts.mail.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      await vi.advanceTimersByTimeAsync(700)

      facts.recordInput(PTY_ID, 'driving', 'please do not deploy unless')
      typed = true
      await vi.advanceTimersByTimeAsync(20_000)

      expect(entersAfterTyped).toBe(0)
    } finally {
      db.close()
    }
  })

  it('distinguishes open-question answers from drafts and follow-ups on an unrecognized prompt', async () => {
    type QuestionCase = {
      name: string
      before?: string
      during: string[]
      slowFollowUp?: string
      expectedDeliveredBeforeEnter: boolean
    }
    const cases: QuestionCase[] = [
      { name: 'answered with 1 and left', during: ['1'], expectedDeliveredBeforeEnter: true },
      {
        name: 'draft before question, answered with Enter',
        before: 'please do not deploy unless',
        during: ['\r'],
        expectedDeliveredBeforeEnter: false
      },
      {
        name: 'answered with 1 then follow-up typed before close report',
        during: ['1'],
        slowFollowUp: 'also check the logs',
        expectedDeliveredBeforeEnter: false
      }
    ]
    for (const testCase of cases) {
      vi.useFakeTimers()
      const db = createDatabase('orca-question-keys-')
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
      const key = async (k: string) => {
        facts.recordInput(PTY_ID, 'driving', k)
        runtime.parts.ingestion.onPtyData(PTY_ID, paintUnrecognizedComposer(k), Date.now())
        await vi.advanceTimersByTimeAsync(40)
      }
      try {
        await runtime.parts.queries.listTerminals()
        runtime.parts.ingestion.onPtyData(PTY_ID, paintUnrecognizedComposer(''), Date.now())
        setStatus('done')
        await vi.advanceTimersByTimeAsync(4_000)

        if (testCase.before) {
          for (const ch of testCase.before) {
            await key(ch)
          }
        }
        setStatus('working')
        await vi.advanceTimersByTimeAsync(3_000)
        setStatus('waiting')
        await vi.advanceTimersByTimeAsync(3_000)

        for (const k of testCase.during) {
          await key(k)
        }
        if (testCase.slowFollowUp) {
          for (const ch of testCase.slowFollowUp) {
            await key(ch)
          }
          await vi.advanceTimersByTimeAsync(5_000)
        }
        setStatus('working')
        await vi.advanceTimersByTimeAsync(3_000)
        setStatus('done')
        await vi.advanceTimersByTimeAsync(3_000)

        const run = createBoundRun(db, testCase.name)
        const message = insertDirectRunMessage(db, run.id, 'Mail')
        runtime.parts.mail.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
        await vi.advanceTimersByTimeAsync(10_000)

        const deliveredBeforeEnter = db.inbox.getMessageById(message.id)?.delivered_at != null
        expect(deliveredBeforeEnter, testCase.name).toBe(testCase.expectedDeliveredBeforeEnter)
        if (!testCase.expectedDeliveredBeforeEnter) {
          expect(pointerCount(write), testCase.name).toBe(0)
          facts.recordInput(PTY_ID, 'driving', '\r')
          runtime.parts.ingestion.onPtyData(PTY_ID, paintUnrecognizedComposer(''), Date.now())
          await vi.advanceTimersByTimeAsync(10_000)
          expect(db.inbox.getMessageById(message.id)?.delivered_at, testCase.name).toEqual(
            expect.any(String)
          )
        }
      } finally {
        db.close()
        vi.clearAllTimers()
        vi.useRealTimers()
      }
    }
  })
})
