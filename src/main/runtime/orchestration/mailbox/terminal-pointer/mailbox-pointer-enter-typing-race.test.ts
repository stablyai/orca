import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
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
        let seq = 1
        write.mockImplementation((_ptyId: string, data: string) => {
          if (isMailboxPointer(data)) {
            runtime.parts.ingestion.onPtyData(PTY_ID, paintAgentComposer(agent, data.trim()), ++seq)
          } else if (data === '\r') {
            runtime.parts.ingestion.onPtyData(PTY_ID, paintAgentComposer(agent, ''), ++seq)
          }
          return true
        })

        runtime.parts.ingestion.onPtyData(PTY_ID, paintAgentComposer(agent), seq)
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
          ++seq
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
        runtime.parts.ingestion.onPtyData(PTY_ID, paintAgentComposer(agent, ''), ++seq)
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
