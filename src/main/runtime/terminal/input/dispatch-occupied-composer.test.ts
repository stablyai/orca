import { rmSync } from 'node:fs'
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
} from '../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { startHeldPromptPane } from './held-agent-prompt-pane.test-support'

afterEach(() => {
  vi.useRealTimers()
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const RULE = '─'.repeat(80)
const claude = (text: string): string =>
  `\x1b[?2004h\x1b[2J\x1b[H● Ready.\r\n${RULE}\r\n❯ ${text}\x1b7\r\n${RULE}\r\n  ? for shortcuts\x1b8`
const opencode = (text: string): string =>
  `\x1b[?2004h\x1b[2J\x1b[H┃\r\n┃  ${text}\x1b7\r\n┃\r\n┃  Build · model\x1b8`
const rightOfCursor = (text: string): string => `\x1b7${text}\x1b8`

it.each<{
  agent: 'claude' | 'opencode'
  holds: string
  idleScreen: string
  refuseComposerDraft?: boolean
  pastes: boolean
}>([
  { agent: 'claude', holds: 'typed text', idleScreen: claude('/hel'), pastes: false },
  {
    agent: 'claude',
    holds: 'a parked paste',
    idleScreen: claude('[Pasted text #1 +20 lines]'),
    pastes: false
  },
  { agent: 'claude', holds: 'nothing', idleScreen: claude(''), pastes: true },
  {
    agent: 'claude',
    holds: 'a dim suggestion',
    idleScreen: claude(rightOfCursor('\x1b[2mTry "fix lint errors"\x1b[0m')),
    pastes: true
  },
  {
    agent: 'claude',
    holds: 'a suggestion painted without colors',
    idleScreen: claude(rightOfCursor('Try "fix lint errors"')),
    pastes: true
  },
  {
    agent: 'claude',
    holds: 'typed text, sent without the refusal',
    idleScreen: claude('/hel'),
    refuseComposerDraft: false,
    pastes: true
  },
  {
    agent: 'opencode',
    holds: 'the placeholder before 1.18.28',
    idleScreen: opencode(rightOfCursor('Ask anything... "Fix broken tests"')),
    pastes: true
  },
  {
    agent: 'opencode',
    holds: 'the placeholder since 1.18.28',
    idleScreen: opencode(rightOfCursor('Ask anything… "Fix broken tests"')),
    pastes: true
  },
  {
    agent: 'opencode',
    holds: 'typed text that reads like the placeholder',
    idleScreen: opencode('Ask anything... "Fix broken tests"'),
    pastes: false
  }
])(
  'a dispatch into a $agent composer holding $holds pastes=$pastes',
  async ({ agent, idleScreen, refuseComposerDraft = true, pastes }) => {
    const pane = await startHeldPromptPane({ agent, idleScreen })
    try {
      const sent = pane.send('Carry out the task.', {
        inputKind: 'orchestration',
        refuseComposerDraft
      })
      if (pastes) {
        await sent
        expect(pane.writes[0]).toContain('Carry out the task.')
      } else {
        await expect(sent).rejects.toMatchObject({ code: 'agent_prompt_composer_not_empty' })
        expect(pane.writes).toEqual([])
      }
    } finally {
      await pane.exit()
    }
  }
)

it('dispatches while the composer holds a mail notice that still waits for its Enter', async () => {
  vi.useFakeTimers()
  const db = createDatabase('orca-dispatch-over-mail-notice-')
  const { runtime, write } = await createRuntime(db, {
    launchAgent: 'claude',
    foregroundProcess: 'claude',
    size: { cols: 240, rows: 40 }
  })
  try {
    await runtime.listTerminals()
    let seq = 1
    write.mockImplementation((_ptyId: string, data: string) => {
      if (isMailboxPointer(data)) {
        runtime.onPtyData(PTY_ID, claude(data.trim()), ++seq)
      }
      return true
    })
    runtime.onPtyData(PTY_ID, `\x1b]0;✳ Claude Code\x07${claude('')}`, seq)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    await vi.advanceTimersByTimeAsync(4_000)
    insertDirectRunMessage(db, createBoundRun(db, 'Mail, then a dispatch').id, 'Incoming update')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    expect(pointerCount(write)).toBe(1)

    const cancel = new AbortController()
    const sent = runtime.sendTerminalAgentPrompt(TERMINAL_HANDLE, 'Carry out the task.', {
      inputKind: 'orchestration',
      refuseComposerDraft: true,
      signal: cancel.signal
    })
    const settled = sent.catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(100)

    const written = write.mock.calls.map(([, data]) => String(data))
    expect(written).not.toContain('\r')
    expect(written.at(-1)).toContain('Carry out the task.')
    cancel.abort()
    await settled
  } finally {
    db.close()
  }
})
