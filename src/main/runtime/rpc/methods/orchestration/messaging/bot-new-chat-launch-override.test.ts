import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { AgentModelCatalogService } from '../../../../../native-chat/agent-model-catalog/agent-model-catalog-service'
import type { RuntimeHostPart } from '../../../../construction/runtime-host-part'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import {
  DOCS_REQUEST,
  RANGER_THREAD,
  journals,
  message,
  serveLiveChats,
  setupBotMail,
  startBotSession
} from './bot-recipient.test-fixture'
import { botChatRecordRow } from '../../bots/chats/chat-list'
import type * as RecipientRouting from './recipient-routing'
import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'

const agentChoicesMock = vi.hoisted(() => ({
  hostBotAgentChoices: vi.fn(),
  hostOffersNewChatAgent: vi.fn()
}))

vi.mock(
  '../../../../../bots/chats/bot-session-tabs',
  async () => (await import('./bot-recipient.test-fixture')).botSessionTabsMock
)
vi.mock(
  '../../../../../bots/hosts/bot-structured-host',
  async () => (await import('./bot-recipient.test-fixture')).botChatSessionMock
)
vi.mock(
  '../../../../../bots/chats/bot-chat-session',
  async () => (await import('./bot-recipient.test-fixture')).botChatSessionMock
)
vi.mock(
  '../../../../../bots/chats/bot-chat-mail-hold',
  async () => (await import('./bot-recipient.test-fixture')).botChatMailHoldMock
)
vi.mock(
  '../../../../../bots/chats/bot-chat-status-line',
  async () => (await import('./bot-recipient.test-fixture')).botChatStatusLineMock
)
vi.mock('./recipient-routing', async (original) =>
  (await import('./bot-recipient.test-fixture')).recipientRoutingMock(
    await original<typeof RecipientRouting>()
  )
)
vi.mock('../../bots/roster/agent-choices', async (original) => ({
  ...(await original<object>()),
  hostBotAgentChoices: (...args: unknown[]) => agentChoicesMock.hostBotAgentChoices(...args),
  hostOffersNewChatAgent: (...args: unknown[]) => agentChoicesMock.hostOffersNewChatAgent(...args)
}))

const OWNER_TURN = [
  message('m0', { typedBy: { by: 'host' } }),
  message('t0', { kind: 'turn', turnId: 'p0', state: 'running', userItemId: 'm0' })
]

describe('orchestration.send --chat new per-chat agent/model/effort overrides', () => {
  const harness = createOrchestrationRpcHarness()
  let mail: ReturnType<typeof setupBotMail>

  beforeEach(() => {
    mail = setupBotMail(harness)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: setup validation only reads getSettings() from the host store.
    const storeStub = { getSettings: () => ({}) } as unknown as ReturnType<
      RuntimeHostPart['requireStore']
    >
    vi.spyOn(mail.runtime.parts.host, 'requireStore').mockReturnValue(storeStub)
    mail.bots[1] = {
      ...mail.bots[1]!,
      agent: 'claude',
      launch: { model: 'claude-opus-4-6', options: { effort: 'high' } }
    }
    journals[RANGER_THREAD] = [...OWNER_TURN]
    serveLiveChats()
    agentChoicesMock.hostBotAgentChoices.mockReset()
    agentChoicesMock.hostBotAgentChoices.mockResolvedValue({
      agents: ['claude', 'codex'],
      unavailable: {},
      newChatAgents: []
    })
    agentChoicesMock.hostOffersNewChatAgent.mockReset()
    agentChoicesMock.hostOffersNewChatAgent.mockResolvedValue(true)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: loadCatalogContext only calls read() on the model catalog service.
    const catalogStub = {
      read: async ({ agent }: { agent: string }) =>
        agent === 'codex'
          ? {
              origin: 'live',
              models: [
                {
                  id: 'gpt-5.4',
                  label: 'GPT-5.4',
                  isDefault: true,
                  effortsKnown: true,
                  efforts: [
                    { value: 'low', label: 'Low' },
                    { value: 'medium', label: 'Medium' },
                    { value: 'high', label: 'High' }
                  ]
                },
                {
                  id: 'gpt-5.4-mini',
                  label: 'GPT-5.4 Mini',
                  effortsKnown: true,
                  efforts: [
                    { value: 'low', label: 'Low' },
                    { value: 'medium', label: 'Medium' }
                  ]
                }
              ]
            }
          : {
              origin: 'live',
              models: [
                {
                  id: 'claude-opus-4-6',
                  label: 'Claude Opus 4.6',
                  isDefault: true,
                  effortsKnown: true,
                  efforts: [
                    { value: 'medium', label: 'Medium' },
                    { value: 'high', label: 'High' }
                  ]
                },
                {
                  id: 'claude-sonnet-4-6',
                  label: 'Claude Sonnet 4.6',
                  effortsKnown: true,
                  efforts: [
                    { value: 'low', label: 'Low' },
                    { value: 'medium', label: 'Medium' }
                  ]
                }
              ]
            }
    } as unknown as AgentModelCatalogService
    vi.spyOn(mail.runtime.parts.chatHost, 'structuredAgentModelCatalog').mockResolvedValue(
      catalogStub
    )
  })

  afterEach(() => {
    setStructuredAgentSessionHost(null)
    vi.restoreAllMocks()
    harness.cleanup()
  })

  it('starts a new chat with overridden agent, model and effort without mutating bot defaults', async () => {
    const receipt = await mail.sent(RANGER_THREAD, {
      to: 'bot:Docs',
      chat: 'new',
      type: 'handoff',
      subject: 'Run codex triage',
      agent: 'codex',
      model: 'gpt-5.4-mini',
      effort: 'low'
    })

    expect(startBotSession).toHaveBeenCalledTimes(1)
    const startedBot = startBotSession.mock.calls[0]?.[1]
    const startedInput = startBotSession.mock.calls[0]?.[2]
    expect(startedBot).toMatchObject({
      id: 'docs',
      agent: 'codex',
      launch: { model: 'gpt-5.4-mini', options: { effort: 'low' } }
    })
    expect(startedInput?.actsFor?.launchPinned).toBe(true)
    expect(
      mail.db.botConversationActsFor.getBotConversationActsFor(DOCS_REQUEST)?.launchPinned
    ).toBe(true)

    // Saved bot defaults remain untouched.
    expect(mail.bots[1]).toMatchObject({
      agent: 'claude',
      launch: { model: 'claude-opus-4-6', options: { effort: 'high' } }
    })

    // Receipt exposes the new chat id and resolved launch settings.
    expect(receipt.newChat).toEqual({
      chatId: DOCS_REQUEST,
      agent: 'codex',
      model: 'gpt-5.4-mini',
      effort: 'low'
    })
  })

  it('switches only model on the bot default agent and reconciles unsupported carried effort', async () => {
    const receipt = await mail.sent(RANGER_THREAD, {
      to: 'bot:Docs',
      chat: 'new',
      type: 'question',
      subject: 'Quick check',
      model: 'claude-sonnet-4-6'
    })

    expect(startBotSession).toHaveBeenCalledTimes(1)
    // Bot default had effort=high, which claude-sonnet-4-6 does not support; carried effort is reconciled away.
    expect(startBotSession.mock.calls[0]?.[1]).toMatchObject({
      agent: 'claude',
      launch: { model: 'claude-sonnet-4-6' }
    })
    expect(receipt.newChat).toEqual({
      chatId: DOCS_REQUEST,
      agent: 'claude',
      model: 'claude-sonnet-4-6'
    })
    expect(mail.bots[1]?.launch).toEqual({
      model: 'claude-opus-4-6',
      options: { effort: 'high' }
    })
  })

  it('rejects invalid model or unsupported effort before creating any chat or storing mail', async () => {
    await expect(
      mail.send(RANGER_THREAD, {
        to: 'bot:Docs',
        chat: 'new',
        type: 'handoff',
        subject: 'Bad model',
        agent: 'codex',
        model: 'nonexistent-model'
      })
    ).rejects.toThrow(/Model "nonexistent-model" is not available for codex/)
    expect(startBotSession).not.toHaveBeenCalled()

    await expect(
      mail.send(RANGER_THREAD, {
        to: 'bot:Docs',
        chat: 'new',
        type: 'handoff',
        subject: 'Bad effort',
        agent: 'codex',
        model: 'gpt-5.4-mini',
        effort: 'high'
      })
    ).rejects.toThrow(/Model "gpt-5.4-mini" on codex does not support effort "high"/)
    expect(startBotSession).not.toHaveBeenCalled()

    await expect(
      mail.send(RANGER_THREAD, {
        to: 'bot:Docs',
        chat: 'new',
        type: 'handoff',
        subject: 'Unknown agent',
        agent: 'not-a-real-agent'
      })
    ).rejects.toThrow(/Bot agent "not-a-real-agent" cannot run bot chats on this host/)
    expect(startBotSession).not.toHaveBeenCalled()
  })

  it('rejects --agent/--model/--effort without --chat new or for non-bot recipients at the host schema', async () => {
    await expect(
      mail.send(RANGER_THREAD, {
        to: 'bot:Docs',
        type: 'handoff',
        subject: 'Missing chat new',
        model: 'claude-sonnet-4-6'
      })
    ).rejects.toThrow(/--agent, --model, and --effort require --chat new/)

    await expect(
      mail.send(RANGER_THREAD, {
        to: 'dispatch:d1',
        chat: 'new',
        type: 'handoff',
        subject: 'Not a bot',
        agent: 'codex'
      })
    ).rejects.toThrow(/--agent, --model, and --effort require --to bot:<name> with --chat new/)
    expect(startBotSession).not.toHaveBeenCalled()
  })

  it('exposes per-chat agent, model and effort in bot chat rows', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: botChatRecordRow only reads sessionId, provider, options, conversationName, updatedAt, lastTurn, and clearedInto fields.
    const record = {
      sessionId: DOCS_REQUEST,
      provider: 'codex',
      options: { model: 'gpt-5.4-mini', effort: 'low' },
      conversationName: 'Run codex triage',
      updatedAt: 1_700_000_000_000,
      providerHandleChain: []
    } as unknown as AgentSessionConversationView
    const row = botChatRecordRow(record, (id) => id, new Map())
    expect(row).toMatchObject({
      id: DOCS_REQUEST,
      agent: 'codex',
      model: 'gpt-5.4-mini',
      effort: 'low'
    })
  })
})
