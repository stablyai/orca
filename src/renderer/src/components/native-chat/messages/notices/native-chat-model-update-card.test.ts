// @vitest-environment happy-dom
// Saved chats hold older hosts' sentences, so each case renders a stored row and reads what the person sees.
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, expect, it } from 'vitest'
import type { AgentCliUpdateHost } from '#shared/agent-launch/installation/agent-cli-update-runs'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import type { AgentSessionCliTooOld } from '#shared/agent-session/failures/agent-session-failure-details'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { useAppStore } from '@/store/index'
import {
  NativeChatHostSetupContext,
  type NativeChatHostSetup
} from '../../host-access/native-chat-host-setup'
import { NativeChatNoticeRow } from './NativeChatNoticeRow'

const CLAUDE = { model: 'Opus 5.5', agent: 'claude', minVersion: '2.1.280' } as const
const CODEX = { model: 'GPT-6.3 Astra', agent: 'codex', cliVersion: '0.170.0' } as const
const ROW = 'refused'

afterEach(cleanup)

type Waiting = NonNullable<NonNullable<NativeChatHostSetup['refusedModels']>['waiting']>

function shown(
  tooOld: AgentSessionCliTooOld,
  host: Partial<AgentCliUpdateHost> = {},
  { savedText, waiting }: { savedText?: string; waiting?: Partial<Waiting> } = {}
): string {
  useAppStore.setState({
    agentCliUpdates: new Map([['', { updates: [], runs: {}, ...host }]]),
    checkAgentCliUpdatesOnOpen: async () => {}
  })
  const words = agentSessionFailureWords(
    agentSessionFailureFact('modelUnavailable', { cliTooOld: tooOld }),
    { surface: 'row' }
  )
  const setup: NativeChatHostSetup = {
    signIn: null,
    install: null,
    host: { kind: 'local' },
    refusedModels: waiting
      ? {
          waiting: {
            rowId: ROW,
            tooOld: CLAUDE,
            sessionId: 'chat',
            goesOn: 'turn',
            shows: 'updated',
            goingOn: false,
            sendAgain: null,
            ...waiting
          },
          hiddenRows: new Set(),
          quietTurns: new Set()
        }
      : null
  }
  const { container } = render(
    createElement(
      NativeChatHostSetupContext.Provider,
      { value: setup },
      createElement(NativeChatNoticeRow, {
        messageId: ROW,
        block: { type: 'text', tone: 'error', ...words, text: savedText ?? words.text }
      })
    )
  )
  return container.textContent ?? ''
}

it.each([
  [CLAUDE, undefined, 'Opus 5.5 needs a Claude update'],
  [CLAUDE, 'Opus 5.5 requires Claude Code 2.1.280 or later.', 'Opus 5.5 needs a Claude update'],
  [CODEX, undefined, 'GPT-6.3 Astra needs a Codex update'],
  [CODEX, 'GPT-6.3 Astra requires a newer Codex CLI.', 'GPT-6.3 Astra needs a Codex update']
] as const)(
  'says %o needs an update, whatever sentence was saved (%s)',
  (tooOld, savedText, text) => {
    expect(shown(tooOld, {}, { savedText })).toBe(text)
  }
)

it('says what to do once the update landed', () => {
  const claude = { installed: { claude: '2.1.354' } }
  const codex = { installed: { codex: '0.177.0' } }
  const sendAgain = { run: () => {}, busy: false }
  expect(shown(CLAUDE, claude, { waiting: { goesOn: 'unsent' } })).toBe('Claude updated.')
  cleanup()
  expect(shown(CLAUDE, claude, { waiting: { goesOn: 'unsent', sendAgain } })).toBe(
    'Claude updatedSend again'
  )
  cleanup()
  expect(shown(CLAUDE, claude, { waiting: {} })).toBe('Claude updated. Send a message to continue.')
  cleanup()
  expect(shown(CLAUDE, claude)).toBe('Claude updatedStart a new chat to use the new version.')
  cleanup()
  expect(shown(CODEX, codex)).toBe('Codex updatedSend again.')
})

const claudeUpdate = {
  agent: 'claude',
  installedVersion: '2.1.278',
  latestVersion: '2.1.354'
} as const
const UNWRITABLE =
  "Orca can't update Claude Code: it's installed in /usr/local/lib, which this account can't write to. Update it with the tool that installed it."

it.each([
  [UNWRITABLE, UNWRITABLE],
  [undefined, 'brew upgrade --cask claude-code'],
  [undefined, 'winget upgrade Anthropic.ClaudeCode']
])('keeps why Orca cannot update behind Details (%s, %s)', (message, command) => {
  const update = { ...claudeUpdate, command, runnable: false, ...(message ? { message } : {}) }
  expect(shown(CLAUDE, { updates: [update] })).toBe(
    "Opus 5.5 needs a Claude updateOrca can't update it on this computer. Choose another model to continue.Details"
  )
  expect(screen.queryByRole('button', { name: 'Update' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Details' }))
  expect(document.querySelector('pre')?.textContent).toBe(message ?? command)
})

it('still offers the error of an update that failed', () => {
  const failed = {
    phase: 'failed',
    output: 'network error',
    latestVersion: '2.1.354',
    finishedAt: 0
  } as const
  const update = { ...claudeUpdate, command: 'claude update', runnable: true }
  expect(shown(CLAUDE, { updates: [update], runs: { claude: failed } })).toBe(
    'Opus 5.5 needs a Claude updateTry againUpdate failed: view error'
  )
})
