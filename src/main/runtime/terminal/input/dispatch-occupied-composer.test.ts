import { rmSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import {
  createBoundRun,
  createDatabase,
  createRuntime,
  insertDirectRunMessage,
  isMailboxPointer,
  PANE_KEY,
  pointerCount,
  PTY_ID,
  SECOND_PANE_KEY,
  temporaryDirectories,
  TERMINAL_HANDLE
} from '../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { createRootDispatch } from '../../orchestration/db/root-dispatch-test-fixture'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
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
    const composer = agent === 'claude' ? claude : opencode
    const pane = await startHeldPromptPane({
      agent,
      idleScreen,
      afterPaste: `${composer('Carry out the task.')}\x1b[?25h`,
      onEnter: () => composer('')
    })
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

async function startClaudeMailPane(db: OrchestrationDb) {
  const { runtime, write } = await createRuntime(db, {
    launchAgent: 'claude',
    foregroundProcess: 'claude',
    size: { cols: 240, rows: 40 }
  })
  await runtime.listTerminals()
  let seq = 0
  const paint = (data: string): Promise<unknown> => {
    runtime.onPtyData(PTY_ID, data, ++seq)
    return runtime.serializeMainTerminalBuffer(PTY_ID)
  }
  write.mockImplementation((_ptyId: string, data: string) => {
    if (isMailboxPointer(data)) {
      void paint(claude(data.trim()))
    }
    return true
  })
  await paint(`\x1b]0;✳ Claude Code\x07${claude('')}`)
  await vi.advanceTimersByTimeAsync(4_000)
  return {
    runtime,
    write,
    paint,
    written: () => write.mock.calls.map(([, data]) => String(data)),
    dispatch: async (): Promise<unknown> => {
      const cancel = new AbortController()
      const settled = runtime
        .sendTerminalAgentPrompt(TERMINAL_HANDLE, 'Carry out the task.', {
          inputKind: 'orchestration',
          refuseComposerDraft: true,
          signal: cancel.signal
        })
        .catch((error: unknown) => error)
      await vi.advanceTimersByTimeAsync(100)
      cancel.abort()
      return settled
    }
  }
}

it('dispatches while the composer holds a mail notice that still waits for its Enter', async () => {
  vi.useFakeTimers()
  const db = createDatabase('orca-dispatch-over-mail-notice-')
  try {
    const pane = await startClaudeMailPane(db)
    insertDirectRunMessage(db, createBoundRun(db, 'Mail, then a dispatch').id, 'Incoming update')
    pane.runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await pane.runtime.serializeMainTerminalBuffer(PTY_ID)
    expect(pointerCount(pane.write)).toBe(1)

    await pane.dispatch()
    expect(pane.written()).not.toContain('\r')
    expect(pane.written().at(-1)).toContain('Carry out the task.')
  } finally {
    db.close()
  }
})

it('dispatches over a mail notice left without its Enter, but not once text is typed after it', async () => {
  vi.useFakeTimers()
  const db = createDatabase('orca-dispatch-over-dropped-notice-')
  try {
    const pane = await startClaudeMailPane(db)
    const run = db.createRun({
      objective: 'parent',
      coordinatorHandle: 'term_parent',
      coordinatorPaneKey: SECOND_PANE_KEY
    })
    const dispatch = createRootDispatch(
      db,
      db.createTask({ spec: 'worker task', runId: run.id }).id,
      TERMINAL_HANDLE,
      PANE_KEY,
      undefined,
      pane.runtime.getTerminalProcessIncarnation(TERMINAL_HANDLE) ?? undefined
    )
    const mailbox = `dispatch:${dispatch.id}`
    db.insertMessage({
      from: 'term_parent',
      to: mailbox,
      subject: 'parent reply',
      type: 'status',
      runId: run.id
    })
    pane.runtime.deliverPendingMessagesForHandle(mailbox)
    await pane.runtime.serializeMainTerminalBuffer(PTY_ID)
    expect(pointerCount(pane.write)).toBe(1)
    const notice = pane.written()[0].trim()

    db.completeDispatch(dispatch.id)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(pane.written()).toHaveLength(1)

    await pane.paint(claude(`${notice} and my own words`))
    expect(await pane.dispatch()).toMatchObject({ code: 'agent_prompt_composer_not_empty' })
    expect(pane.written()).toHaveLength(1)

    await pane.paint(claude(notice))
    await pane.dispatch()
    expect(pane.written()).not.toContain('\r')
    expect(pane.written().at(-1)).toContain('Carry out the task.')
  } finally {
    db.close()
  }
})
