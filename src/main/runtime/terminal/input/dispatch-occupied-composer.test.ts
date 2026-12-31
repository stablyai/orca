import { rmSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import { temporaryDirectories } from '../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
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
