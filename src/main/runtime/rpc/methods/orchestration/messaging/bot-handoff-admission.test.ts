import { afterEach, expect, test, vi } from 'vitest'
import type { AgentSessionModelOption } from '#shared/agent-session/options/model-catalog/agent-session-model-option'
import type { AgentModelCatalogService } from '../../../../../native-chat/agent-model-catalog/agent-model-catalog-service-contract'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { RpcDispatcher } from '../../../dispatcher'
import { ORCHESTRATION_SEND_METHODS } from './send-methods'
import { DOCS_REQUEST, setupBotMail } from './bot-recipient.test-fixture'
import type * as BotChatSession from '../../../../../bots/chats/bot-chat-session'
import type * as RecipientRouting from './recipient-routing'

const { chats } = vi.hoisted(() => ({ chats: new Map<string, Readonly<Record<string, string>>>() }))
vi.mock('../../structured-agent-session-create-background', () => ({
  createBackgroundStructuredAgentSession: async ({
    envelope,
    options
  }: {
    envelope: { sessionId: string }
    options: Readonly<Record<string, string>>
  }) => {
    chats.set(DOCS_REQUEST, options)
    return { ok: true, value: { sessionId: envelope.sessionId } }
  }
}))
vi.mock('../../../../../bots/chats/bot-chat-session', async (original) => ({
  ...(await original<typeof BotChatSession>()),
  requireStructuredHost: (await import('./bot-recipient.test-fixture')).botChatSessionMock
    .requireStructuredHost
}))
vi.mock('./recipient-routing', async (original) =>
  (await import('./bot-recipient.test-fixture')).recipientRoutingMock(
    await original<typeof RecipientRouting>()
  )
)

const harness = createOrchestrationRpcHarness()
const handoff = { to: 'bot:docs', type: 'handoff', chat: 'new', subject: 'Review' }

afterEach(() => {
  chats.clear()
  harness.cleanup()
  vi.restoreAllMocks()
})

function listed(id: string, efforts: string[], resolvedModel?: string): AgentSessionModelOption {
  return {
    id,
    label: id,
    isDefault: false,
    resolvedModel,
    efforts: efforts.map((value) => ({ value, label: value }))
  }
}

function setup(
  models?: AgentSessionModelOption[],
  onRead?: (bots: ReturnType<typeof setupBotMail>['bots']) => void
) {
  const { runtime, db, bots } = setupBotMail(harness)
  const catalog = {
    prepareSaved: async () => {
      onRead?.(bots)
      return models
        ? { origin: 'probe' as const, fetchedAt: 1, models }
        : { origin: 'unknown' as const }
    }
  } satisfies Pick<AgentModelCatalogService, 'prepareSaved'>
  vi.spyOn(runtime, 'structuredAgentModelCatalog').mockResolvedValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handoff reads only prepareSaved.
    catalog as unknown as AgentModelCatalogService
  )
  return {
    runtime,
    db,
    bot: bots[1]!,
    send: (params: { model: string; effort?: string }) =>
      harness.call('orchestration.send', { ...handoff, ...params }, { runtime })
  }
}

test('a Codex handoff seeds the new chat with explicit options and leaves its bot launch intact', async () => {
  const { bot, send } = setup([listed('gpt-5.5', ['medium', 'high'])])
  bot.launch = { model: 'gpt-5.6-sol', options: { effort: 'xhigh', serviceTier: 'priority' } }
  await expect(send({ model: 'gpt-5.5', effort: 'high' })).resolves.toMatchObject({
    message: { subject: 'Review' }
  })
  expect(chats.get(DOCS_REQUEST)).toEqual({
    model: 'gpt-5.5',
    effort: 'high',
    permissionMode: 'ask'
  })
  expect(bot.launch).toEqual({
    model: 'gpt-5.6-sol',
    options: { effort: 'xhigh', serviceTier: 'priority' }
  })
})

test('a Claude alias preserves compatible effort from the same resolved model', async () => {
  const { bot, send } = setup([listed('opus', ['medium', 'max'], 'claude-opus-5-5')])
  bot.agent = 'claude'
  bot.launch = { model: 'claude-opus-5-5', options: { effort: 'max', fastMode: 'false' } }
  await send({ model: 'opus' })
  expect(chats.get(DOCS_REQUEST)).toEqual({
    model: 'opus',
    effort: 'max',
    fastMode: 'false',
    permissionMode: 'ask'
  })
})

test('a Claude model change drops effort the target does not offer', async () => {
  const { bot, send } = setup([listed('opus', ['max']), listed('sonnet', ['medium', 'high'])])
  bot.agent = 'claude'
  bot.launch = { model: 'opus', options: { effort: 'max' } }
  await send({ model: 'sonnet' })
  expect(chats.get(DOCS_REQUEST)).toEqual({ model: 'sonnet', permissionMode: 'ask' })
})

test.each([
  { agent: 'gemini', model: 'gemini-pro', effort: undefined, code: 'invalid_argument' },
  { agent: 'codex', model: 'missing', effort: undefined, code: 'invalid_argument' },
  { agent: 'codex', model: 'gpt-5.5', effort: 'ultra', code: 'invalid_argument' },
  { agent: 'codex', model: 'gpt-5.5', effort: 'xhigh', code: 'invalid_argument' },
  { agent: 'codex', model: 'gpt-5.5', effort: undefined, code: 'capability_unsupported' }
] as const)(
  'refuses $agent/$model/$effort without creating a chat or leaving mail',
  async ({ agent, model, effort, code }) => {
    const { bot, db, send } = setup(
      code === 'capability_unsupported' ? undefined : [listed('gpt-5.5', ['high'])]
    )
    bot.agent = agent
    await expect(send({ model, effort })).rejects.toMatchObject({ code })
    expect(chats.size).toBe(0)
    expect(db.db.prepare('SELECT message_id FROM bot_requests').all()).toEqual([])
  }
)

test('releases the request without starting a chat if the bot changes agents during catalog lookup', async () => {
  const { bot, db, send } = setup([listed('gpt-5.5', ['high'])], (bots) => {
    bots[1] = { ...bots[1]!, agent: 'claude' }
  })
  bot.launch = { model: 'gpt-5.5' }
  await expect(send({ model: 'gpt-5.5', effort: 'high' })).rejects.toMatchObject({
    code: 'invalid_argument'
  })
  expect(chats.size).toBe(0)
  expect(db.db.prepare('SELECT message_id FROM bot_requests').all()).toEqual([])
})

test('uses OpenCode’s verified variants to admit a provider/model#variant selector', async () => {
  const { bot, send } = setup([listed('provider/model', ['high'])])
  bot.agent = 'opencode'
  bot.launch = { model: 'provider/model' }
  await send({ model: 'provider/model#high' })
  expect(chats.get(DOCS_REQUEST)).toEqual({ model: 'provider/model#high', permissionMode: 'ask' })
})

test('refuses paired RPCs before a peer Run can be recorded', async () => {
  const { db, runtime } = setup()
  const dispatcher = new RpcDispatcher({ runtime, methods: ORCHESTRATION_SEND_METHODS })
  const conversationId = 'peerconv_000000000001'
  const response = await dispatcher.dispatch(
    {
      id: 'handoff',
      authToken: 'fixture',
      method: 'orchestration.send',
      orchestrationContractVersion: 1,
      orchestrationPeerRun: { runId: 'run_example', conversationId, label: 'Fixture' },
      params: { ...handoff, model: 'gpt-5.5' }
    },
    {
      pairedDeviceId: 'fixture-device',
      authenticatedCallerFingerprint: 'fixture-pairing',
      clientKind: 'runtime',
      callerScope: { kind: 'runtime-paired', grants: [] }
    }
  )
  expect(response).toMatchObject({ ok: false, error: { code: 'capability_unsupported' } })
  expect(db.peerRuns.getPeerRunForConversation(conversationId)).toBeUndefined()
  expect(chats.size).toBe(0)
})
