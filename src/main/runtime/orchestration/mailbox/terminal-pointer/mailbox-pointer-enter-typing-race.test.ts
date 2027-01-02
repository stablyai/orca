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
})

const DRAFT = 'please do not deploy unless'

/** A resting agent whose Enter sends what its box holds. No reader knows Droid's box. */
async function openTerminal(agent: 'claude' | 'droid') {
  vi.useFakeTimers()
  const db = createDatabase(`orca-unsent-text-${agent}-`)
  let hookRows: AgentStatusIpcPayload[] = []
  const { runtime, write, requestRepaint } = await createRuntime(db, {
    launchAgent: agent,
    foregroundProcess: agent,
    size: { cols: 200, rows: 40 },
    getAgentStatusSnapshot: () => hookRows,
    foregroundObservation: { foregroundKind: 'non-shell', processName: agent }
  })
  const { ingestion, mail, queries, records } = runtime.parts
  records.terminalRunFacts.recordSpawnCommit({ id: PTY_ID, incarnationId: 'mailbox-incarnation' })
  const sent: string[] = []
  const box = { text: '', takesEnter: true }
  const show = (text: string) => {
    box.text = text
    ingestion.onPtyData(
      PTY_ID,
      agent === 'claude'
        ? paintAgentComposer('claude', text)
        : `\x1b[H\x1b[2J\x1b[22;1H| > ${text}\x1b[22;${text.length + 5}H`,
      Date.now()
    )
  }
  write.mockImplementation((_ptyId: string, data: string) => {
    if (isMailboxPointer(data)) {
      show(box.text + data.trim())
    } else if (data === '\r') {
      sent.push(box.text)
      if (box.takesEnter) {
        show('')
      }
    }
    return true
  })
  const press = (key: string) =>
    records.terminalRunFacts.recordInput(PTY_ID, 'driving', key, Date.now())
  const setStatus = async (state: 'working' | 'waiting' | 'done') => {
    if (state !== 'waiting') {
      const title = `${agent} ${state === 'done' ? 'ready' : 'working'}`
      ingestion.onPtyData(PTY_ID, `\x1b]0;${title}\x07`, Date.now())
    }
    const at = Date.now()
    hookRows = [
      {
        paneKey: PANE_KEY,
        terminalHandle: TERMINAL_HANDLE,
        connectionId: null,
        agentType: agent,
        state,
        prompt: '',
        receivedAt: at,
        stateStartedAt: at
      }
    ]
    await vi.advanceTimersByTimeAsync(3_000)
  }
  await queries.listTerminals()
  show('')
  await setStatus('done')
  return {
    db,
    write,
    requestRepaint,
    sent,
    box,
    show,
    press,
    setStatus,
    async type(text: string) {
      for (const key of text) {
        press(key)
        show(box.text + key)
        await vi.advanceTimersByTimeAsync(40)
      }
    },
    sendMail() {
      const run = createBoundRun(db, 'Unsent text')
      const message = insertDirectRunMessage(db, run.id, 'Mail')
      mail.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
      return {
        isDelivered: () => db.inbox.getMessageById(message.id)?.delivered_at != null,
        readHold: () => mail.readTerminalMailHold(`run:${run.id}`)
      }
    }
  }
}

// Each of these sent a person's unsent text, or lost the mail.
describe('Agent mail and text a person has not sent', () => {
  it.each(['typed before the mail', 'typed over the notice'])(
    'waits for Enter in a prompt Orca cannot read: %s',
    async (when) => {
      const t = await openTerminal('droid')
      try {
        const before = when === 'typed before the mail'
        if (before) {
          await t.type(DRAFT)
          await vi.advanceTimersByTimeAsync(5_000)
        }
        const mail = t.sendMail()
        await vi.advanceTimersByTimeAsync(150)
        expect(pointerCount(t.write)).toBe(before ? 0 : 1)
        if (!before) {
          await t.type(DRAFT)
        }
        await vi.advanceTimersByTimeAsync(15 * 60_000)
        expect(t.sent).toEqual([])
        expect(mail.isDelivered()).toBe(false)
        expect(mail.readHold()).toEqual({ kind: 'draft' })

        t.press('\r')
        t.show('')
        await vi.advanceTimersByTimeAsync(10_000)
        expect(t.sent).toHaveLength(1)
        expect(t.sent[0]).not.toContain(DRAFT)
        expect(mail.isDelivered()).toBe(true)
      } finally {
        t.db.close()
      }
    }
  )

  it('waits while typed text is not drawn, and asks for the paint that ends the wait', async () => {
    const t = await openTerminal('claude')
    try {
      t.press(DRAFT)
      await vi.advanceTimersByTimeAsync(5_000)
      const mail = t.sendMail()
      await vi.advanceTimersByTimeAsync(15 * 60_000)
      expect(t.sent).toEqual([])
      expect(mail.readHold()).toEqual({ kind: 'draft' })

      // A stalled program misses the first request.
      t.requestRepaint.mockImplementationOnce(async () => true)
      t.requestRepaint.mockImplementation(async () => {
        t.show('')
        return true
      })
      // In an empty box Esc draws nothing.
      t.press('\x1b')
      await vi.advanceTimersByTimeAsync(10_000)
      expect(mail.isDelivered()).toBe(true)
    } finally {
      t.db.close()
    }
  })

  it('presses no second Enter once the person types', async () => {
    const t = await openTerminal('claude')
    try {
      t.box.takesEnter = false
      t.sendMail()
      await vi.advanceTimersByTimeAsync(700)
      expect(t.sent).toHaveLength(1)
      t.press(DRAFT)
      await vi.advanceTimersByTimeAsync(20_000)
      expect(t.sent).toHaveLength(1)
    } finally {
      t.db.close()
    }
  })

  it.each([
    { name: 'answered with one key', before: '', key: '1', after: '', waits: false },
    { name: 'Enter over an older draft', before: DRAFT, key: '\r', after: '', waits: true },
    {
      name: 'text typed before the answer is known',
      before: '',
      key: '1',
      after: DRAFT,
      waits: true
    }
  ])('tells an answer to a question from unsent text: $name', async (c) => {
    const t = await openTerminal('droid')
    try {
      await t.type(c.before)
      await t.setStatus('working')
      await t.setStatus('waiting')
      t.press(c.key)
      await t.type(c.after)
      t.show(c.before + c.after)
      await vi.advanceTimersByTimeAsync(5_000)
      await t.setStatus('working')
      await t.setStatus('done')
      const mail = t.sendMail()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(mail.isDelivered()).toBe(!c.waits)

      t.press('\r')
      t.show('')
      await vi.advanceTimersByTimeAsync(10_000)
      expect(mail.isDelivered()).toBe(true)
      expect(pointerCount(t.write)).toBe(1)
    } finally {
      t.db.close()
    }
  })

  it('types no second notice when a question is answered while the Enter waits', async () => {
    const t = await openTerminal('droid')
    try {
      t.db.db.exec(`CREATE TRIGGER full_disk BEFORE UPDATE OF pointer_enter_pending ON messages
        WHEN NEW.pointer_enter_pending IN (3, 0)
        BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END;`)
      const mail = t.sendMail()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(pointerCount(t.write)).toBe(1)
      await t.setStatus('waiting')
      t.press('1')
      t.show(t.box.text)
      await t.setStatus('done')
      t.db.db.exec('DROP TRIGGER full_disk')
      await vi.advanceTimersByTimeAsync(40_000)
      expect(pointerCount(t.write)).toBe(1)
      expect(t.sent).toHaveLength(1)
      expect(mail.isDelivered()).toBe(true)
    } finally {
      t.db.close()
    }
  })
})
