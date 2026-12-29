import { rmSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import { temporaryDirectories } from '../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { RpcDispatcher } from '../../rpc/dispatcher'
import { TERMINAL_SEND_METHODS } from '../../rpc/methods/terminal/terminal-send-method'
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
// pi-zentui frames Pi's editor and draws the model inside it.
const pi = (text: string): string =>
  `\x1b[?2004h\x1b[2J\x1b[H● Ready.\r\n${RULE}\r\n| ${text}\x1b7\r\n|\r\n| GPT-5.5\r\n${RULE}\r\n~/repo\x1b8`
const composers = { claude, opencode, pi }
const rightOfCursor = (text: string): string => `\x1b7${text}\x1b8`

it.each<{
  agent: keyof typeof composers
  holds: string
  idleScreen: string
  refuseComposerDraft?: boolean
  /** What Pi's extension last said of its input box. */
  reportedDraft?: boolean
  pastes: boolean
}>([
  { agent: 'claude', holds: 'typed text', idleScreen: claude('/hel'), pastes: false },
  {
    agent: 'claude',
    holds: 'a literal placeholder after Ctrl+A in a colored composer',
    idleScreen: claude(
      `\x1b[?25l${rightOfCursor('\x1b[7mT\x1b[27mry "fix lint errors"')}\x1b[38;5;245m`
    ),
    pastes: false
  },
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
  },
  {
    agent: 'pi',
    holds: "only an extension's own rows, which Pi reports empty",
    idleScreen: pi(''),
    reportedDraft: false,
    pastes: true
  },
  {
    agent: 'pi',
    holds: 'text pasted after Pi reported it empty',
    idleScreen: pi('half typed'),
    reportedDraft: false,
    pastes: false
  }
])(
  'a dispatch into a $agent composer holding $holds pastes=$pastes',
  async ({ agent, idleScreen, refuseComposerDraft = true, reportedDraft, pastes }) => {
    const composer = composers[agent]
    const pane = await startHeldPromptPane({
      agent,
      idleScreen,
      afterPaste: `${composer('Carry out the task.')}\x1b[?25h`,
      onEnter: () => composer('')
    })
    vi.spyOn(pane.runtime.parts.input.terminalInputHolds, 'readReportedDraft').mockReturnValue(
      reportedDraft
    )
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

it('refuses a CLI prompt over a draft a person typed, not over one the CLI typed', async () => {
  const pane = await startHeldPromptPane({
    agent: 'claude',
    idleScreen: claude('/hel'),
    afterPaste: `${claude('/helpBuild is green.')}\x1b[?25h`,
    onEnter: () => claude('')
  })
  const { runtime, handle, writes } = pane
  const rpc = new RpcDispatcher({ runtime, methods: TERMINAL_SEND_METHODS })
  const cliSend = (params: { text: string; enter?: true; agentPrompt?: true }) =>
    rpc.dispatch({
      id: 'send',
      authToken: 'token',
      method: 'terminal.send',
      params: { terminal: handle, client: { id: 'orca-cli', type: 'desktop' }, ...params }
    })
  try {
    runtime.parts.records.terminalRunFacts.recordInput('pty-claude', 'driving', '/hel')
    await expect(
      cliSend({ text: 'Build is green.', enter: true, agentPrompt: true })
    ).resolves.toMatchObject({
      ok: true,
      result: { send: { handle, accepted: false, bytesWritten: 0 } }
    })
    expect(writes).toEqual([])

    await cliSend({ text: 'p' })
    await pane.paint(claude('/help'))
    await pane.send('Build is green.', {
      inputKind: 'driving',
      refuseComposerDraft: 'person-typed'
    })
    expect(writes[1]).toContain('Build is green.')
  } finally {
    await pane.exit()
  }
})
