import { rmSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import {
  claudeTerminalHost,
  stubClaudeRows
} from '../../../providers/foreground/process-rows.test-support'
import { temporaryDirectories } from '../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { RpcDispatcher } from '../../rpc/dispatcher'
import { TERMINAL_SEND_METHODS } from '../../rpc/methods/terminal/terminal-send-method'
import { startHeldPromptPane } from './held-agent-prompt-pane.test-support'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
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
// Claude's /model menu, cut to two models.
const claudeMenu = `\x1b[?2004h\x1b[2J\x1b[H● Ready.\r\n${'▔'.repeat(80)}\r\n  Select model\r\n\r\n    1. Opus (default)  Opus 5.6\r\n  ❯ 2. Fable           Fable 5.2\r\n\r\n  ↑/↓ to navigate · enter to save · esc to cancel\x1b[?25l`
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
    holds: 'a parked paste',
    idleScreen: claude('[Pasted text #1 +20 lines]'),
    pastes: false
  },
  {
    agent: 'claude',
    holds: 'only the ! of shell mode',
    idleScreen: claude('').replace('❯ ', '!\u00a0'),
    pastes: false
  },
  // Regression: the Enter after a task chose the highlighted model, and the task was lost.
  { agent: 'claude', holds: 'nothing under an open menu', idleScreen: claudeMenu, pastes: false },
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

it('refuses a CLI prompt and a dispatch once the person opens an editor from Claude', async () => {
  const pane = await startHeldPromptPane({
    agent: 'claude',
    idleScreen: claude(''),
    afterPaste: `${claude('Build is green.')}\x1b[?25h`,
    onEnter: () => claude('')
  })
  const { runtime, handle, writes } = pane
  const { ptyHost } = runtime.parts
  ptyHost.setPtyController({
    ...ptyHost.ptyController!,
    ...claudeTerminalHost('pty-claude', 'inc-1')
  })
  const dispatch = () =>
    pane.send('Build is green.', { inputKind: 'orchestration', refuseComposerDraft: true })
  try {
    stubClaudeRows()
    await dispatch()
    expect(writes.splice(0)[0]).toContain('Build is green.')

    stubClaudeRows('open')
    await pane.paint('\x1b[?1049h\x1b[H\x1b[2Jplease review the login page\r\n~\x1b[H')
    await expect(dispatch()).rejects.toMatchObject({ code: 'agent_prompt_composer_not_empty' })
    const cliSend = await new RpcDispatcher({ runtime, methods: TERMINAL_SEND_METHODS }).dispatch({
      id: 'send',
      authToken: 'token',
      method: 'terminal.send',
      params: {
        terminal: handle,
        client: { id: 'orca-cli', type: 'desktop' },
        text: 'Build is green.',
        enter: true,
        agentPrompt: true
      }
    })
    expect(cliSend).toMatchObject({ result: { send: { accepted: false, bytesWritten: 0 } } })
    expect(writes).toEqual([])
  } finally {
    await pane.exit()
  }
})
