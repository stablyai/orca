import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { DOCS_CHAT, setupBotMail } from './bot-recipient.test-fixture'
import type { RpcContext } from '../../../core'
import { botChat } from '../federation/sending-bot-turn.test-fixture'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'

vi.mock(
  '../../../../../bots/bot-session-tabs',
  async () => (await import('./bot-recipient.test-fixture')).botSessionTabsMock
)
vi.mock(
  '../../../../../bots/bot-chat-session',
  async () => (await import('./bot-recipient.test-fixture')).botChatSessionMock
)
vi.mock(
  '../../../../../bots/bot-chat-mail-hold',
  async () => (await import('./bot-recipient.test-fixture')).botChatMailHoldMock
)
vi.mock(
  '../../../../../bots/bot-chat-status-line',
  async () => (await import('./bot-recipient.test-fixture')).botChatStatusLineMock
)

// A process with no terminal or chat (an automation precheck, a systemd unit) reports to a bot as
// automation:<id>: a name for the mail, never a way to act as a pane or a chat.
const harness = createOrchestrationRpcHarness()
let mail: ReturnType<typeof setupBotMail>

beforeEach(() => {
  mail = setupBotMail(harness)
  const records = new Map([[DOCS_CHAT, botChat('Chat', DOCS_CHAT).record]])
  const host = {
    deps: {
      store: {
        getConversation: (id: string) => records.get(id) ?? null,
        listConversations: () => [...records.values()]
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: routing reads only the host's record store.
  setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
})
afterEach(() => {
  setStructuredAgentSessionHost(null)
  vi.restoreAllMocks()
  harness.cleanup()
})

const FROM = 'automation:nightly-etl'

// The CLI sends no session caller for a process that has none.
const sendAsAutomation = (params: Record<string, unknown>) =>
  harness.call(
    'orchestration.send',
    { to: 'bot:Docs', type: 'status', subject: 'Job done', body: 'exit 0', from: FROM, ...params },
    { runtime: mail.runtime } satisfies RpcContext
  )

const storedMessages = () =>
  mail.db.db.prepare('SELECT from_handle, to_handle, type FROM messages').all()

describe('a terminal-less automation sender', () => {
  it('mails a bot a status under its own name', async () => {
    await sendAsAutomation({})
    expect(storedMessages()).toEqual([
      expect.objectContaining({ from_handle: FROM, type: 'status' })
    ])
  })

  it('takes an omitted type as a status, as a native RPC caller may send it', async () => {
    await sendAsAutomation({ type: undefined })
    expect(storedMessages()).toEqual([
      expect.objectContaining({ from_handle: FROM, type: 'status' })
    ])
  })

  it.each([
    ['a handoff', { type: 'handoff' }],
    ['a worker_done', { type: 'worker_done', outcome: 'succeeded' }],
    ['a heartbeat', { type: 'heartbeat' }],
    ['a Run', { to: 'run:run_1' }],
    ['a terminal', { to: 'term_coord' }],
    ['a group', { to: '@all' }],
    ['no recipient', { to: undefined }],
    ['an interrupt', { interrupt: true }],
    ['a paired server', { on: 'server-1' }],
    ['an empty --on', { on: '' }],
    ['a paired computer', { onClient: 'laptop' }],
    ['an empty --on-client', { onClient: '' }],
    ['a sender pane key', { senderPaneKey: 'tab_coord:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }],
    ['an empty sender pane key', { senderPaneKey: '' }],
    ['an empty name', { from: 'automation:' }],
    ['a name with a space', { from: 'automation:a b' }],
    ['a name by another case', { from: 'Automation:x' }],
    ['a name over 64 characters', { from: `automation:${'a'.repeat(65)}` }]
  ])('refuses %s, sending nothing', async (_label, params) => {
    await expect(sendAsAutomation(params)).rejects.toThrow(
      /automation sender|can only|cannot be combined|no pane/
    )
    expect(storedMessages()).toEqual([])
  })

  it("does not make a pane's environment the automation's identity", async () => {
    await harness.call(
      'orchestration.send',
      { to: 'bot:Docs', type: 'status', subject: 'x', from: FROM },
      {
        runtime: mail.runtime,
        orchestrationCompatibilityEvidence: {
          terminalHandle: 'term_coord',
          paneKey: harness.coordinatorPaneKey
        }
      } satisfies RpcContext
    )
    expect(storedMessages()).toEqual([expect.objectContaining({ from_handle: FROM })])
    expect(
      mail.db.getActiveDispatchForIdentity('term_coord', harness.coordinatorPaneKey)
    ).toBeUndefined()
  })
})
