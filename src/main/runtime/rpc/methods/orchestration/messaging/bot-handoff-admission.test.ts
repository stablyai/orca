import { afterEach, expect, test, vi } from 'vitest'
import type { AgentSessionModelOption } from '#shared/agent-session/options/model-catalog/agent-session-model-option'
import type { AgentModelCatalogService } from '../../../../../native-chat/agent-model-catalog/agent-model-catalog-service-contract'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { RpcDispatcher } from '../../../dispatcher'
import { ORCHESTRATION_SEND_METHODS } from './send-methods'
import {
  botChatSessionMock,
  closeBotSession,
  DOCS_REQUEST,
  journals,
  message,
  RANGER_THREAD,
  setUserConversationName,
  setupBotMail,
  structuredHostFixture
} from './bot-recipient.test-fixture'
import type * as BotChatSession from '../../../../../bots/chats/bot-chat-session'
import type * as RecipientRouting from './recipient-routing'

const { chats, createdSessions } = vi.hoisted(() => {
  const createdSessions: string[] = []
  return {
    chats: new Map<string, Readonly<Record<string, string>>>(),
    createdSessions
  }
})
vi.mock('../../structured-agent-session-create-background', () => ({
  createBackgroundStructuredAgentSession: async ({
    envelope,
    options
  }: {
    envelope: { sessionId: string }
    options: Readonly<Record<string, string>>
  }) => {
    chats.set(DOCS_REQUEST, options)
    createdSessions.push(envelope.sessionId)
    return { ok: true, value: { sessionId: envelope.sessionId } }
  }
}))
vi.mock('../../../../../bots/chats/bot-chat-session', async (original) => ({
  ...(await original<typeof BotChatSession>()),
  requireStructuredHost: (await import('./bot-recipient.test-fixture')).botChatSessionMock
    .requireStructuredHost,
  closeBotSession: (await import('./bot-recipient.test-fixture')).botChatSessionMock.closeBotSession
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
  createdSessions.length = 0
  harness.cleanup()
  botChatSessionMock.requireStructuredHost.mockImplementation(structuredHostFixture)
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

function refuseStructuredHostAfterChatCreation(error: Error) {
  botChatSessionMock.requireStructuredHost.mockImplementation(async () => {
    if (createdSessions.length > 0) {
      throw error
    }
    return structuredHostFixture()
  })
}

function setup(
  models?: AgentSessionModelOption[],
  onRead?: (bots: ReturnType<typeof setupBotMail>['bots']) => void
) {
  const { runtime, db, bots, send } = setupBotMail(harness)
  const bot = bots[1]!
  bot.launch = { model: 'gpt-5.5' }
  journals[RANGER_THREAD] = [message('sender-turn')]
  const prepareSaved = vi.fn<AgentModelCatalogService['prepareSaved']>(async () => {
    onRead?.(bots)
    return models ? { origin: 'probe', fetchedAt: 1, models } : { origin: 'unknown' }
  })
  vi.spyOn(runtime.parts.chatHost, 'structuredAgentModelCatalog').mockResolvedValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handoff reads only prepareSaved.
    { prepareSaved } as unknown as AgentModelCatalogService
  )
  return {
    runtime,
    db,
    bot,
    bots,
    prepareSaved,
    send: (params: { model: string; effort?: string }) =>
      send(RANGER_THREAD, { ...handoff, ...params })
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
  expect(closeBotSession).not.toHaveBeenCalled()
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
  bot.launch = { model: 'opus', options: { effort: 'max', fastMode: 'true' } }
  await send({ model: 'sonnet' })
  expect(chats.get(DOCS_REQUEST)).toEqual({ model: 'sonnet', permissionMode: 'ask' })
})

test('a Cursor handoff accepts an effort only the verified catalog lists', async () => {
  const { bot, send } = setup([listed('gpt-5.3-codex', ['high', 'extra-high'])])
  bot.agent = 'cursor'
  bot.launch = { model: 'gpt-5.3-codex', options: { effort: 'high' } }
  await send({ model: 'gpt-5.3-codex', effort: 'extra-high' })
  expect(chats.get(DOCS_REQUEST)).toEqual({
    model: 'gpt-5.3-codex',
    effort: 'extra-high',
    permissionMode: 'ask'
  })
})

test('a Cursor handoff refuses an effort the verified catalog does not list', async () => {
  const { bot, db, send } = setup([listed('gpt-5.3-codex', ['high', 'extra-high'])])
  bot.agent = 'cursor'
  await expect(send({ model: 'gpt-5.3-codex', effort: 'low' })).rejects.toMatchObject({
    code: 'invalid_argument'
  })
  expect(chats.size).toBe(0)
  expect(db.db.prepare('SELECT message_id FROM bot_requests').all()).toEqual([])
})

test('a model change keeps compatible saved Fast while explicit effort wins', async () => {
  const { bot, send } = setup([
    listed('sonnet', ['medium', 'high']),
    { ...listed('opus', ['medium', 'high']), supportsFastMode: true }
  ])
  bot.agent = 'claude'
  bot.launch = { model: 'sonnet', options: { effort: 'medium', fastMode: 'true' } }
  await send({ model: 'opus', effort: 'high' })
  expect(chats.get(DOCS_REQUEST)).toEqual({
    model: 'opus',
    effort: 'high',
    fastMode: 'true',
    permissionMode: 'ask'
  })
})

test('a model change keeps a saved service tier the target offers', async () => {
  const { bot, send } = setup([
    {
      ...listed('gpt-5.5', ['high']),
      serviceTiers: [{ value: 'priority', label: 'Fast' }]
    }
  ])
  bot.launch = { model: 'gpt-5.6-sol', options: { serviceTier: 'priority' } }
  await send({ model: 'gpt-5.5' })
  expect(chats.get(DOCS_REQUEST)).toEqual({
    model: 'gpt-5.5',
    serviceTier: 'priority',
    permissionMode: 'ask'
  })
})

test('a Cursor base model keeps effort implied by the saved same-model selector', async () => {
  const { bot, send } = setup([listed('gpt-5.3-codex', ['low', 'medium', 'high'])])
  bot.agent = 'cursor'
  bot.launch = { model: 'gpt-5.3-codex-low' }
  await send({ model: 'gpt-5.3-codex' })
  expect(chats.get(DOCS_REQUEST)).toEqual({
    model: 'gpt-5.3-codex',
    effort: 'low',
    permissionMode: 'ask'
  })
})

test('a Cursor explicit effort beats the saved model implied effort', async () => {
  const { bot, send } = setup([listed('gpt-5.3-codex', ['low', 'medium', 'high'])])
  bot.agent = 'cursor'
  bot.launch = { model: 'gpt-5.3-codex-low' }
  await send({ model: 'gpt-5.3-codex', effort: 'high' })
  expect(chats.get(DOCS_REQUEST)).toEqual({
    model: 'gpt-5.3-codex',
    effort: 'high',
    permissionMode: 'ask'
  })
})

test('a Cursor request explicit effort beats the requested alias implied effort', async () => {
  const { bot, send } = setup([listed('gpt-5.3-codex', ['low', 'medium', 'high'])])
  bot.agent = 'cursor'
  bot.launch = { model: 'gpt-5.3-codex' }
  await send({ model: 'gpt-5.3-codex-low', effort: 'high' })
  expect(chats.get(DOCS_REQUEST)).toEqual({
    model: 'gpt-5.3-codex-low',
    effort: 'high',
    permissionMode: 'ask'
  })
})

test('a saved Cursor explicit effort beats the requested alias implied effort', async () => {
  const { bot, send } = setup([listed('gpt-5.3-codex', ['low', 'medium', 'high'])])
  bot.agent = 'cursor'
  bot.launch = { model: 'gpt-5.3-codex', options: { effort: 'high' } }
  await send({ model: 'gpt-5.3-codex-low' })
  expect(chats.get(DOCS_REQUEST)).toEqual({
    model: 'gpt-5.3-codex-low',
    effort: 'high',
    permissionMode: 'ask'
  })
})

test('a Cursor request explicit effort keeps the thinking alias', async () => {
  const { bot, send } = setup([listed('claude-opus-4-8', ['low', 'medium', 'high'])])
  bot.agent = 'cursor'
  bot.launch = { model: 'claude-opus-4-8' }
  await send({ model: 'claude-opus-4-8-thinking-low', effort: 'high' })
  expect(chats.get(DOCS_REQUEST)).toEqual({
    model: 'claude-opus-4-8-thinking-low',
    effort: 'high',
    permissionMode: 'ask'
  })
})

test('a saved Cursor explicit effort keeps the requested thinking alias', async () => {
  const { bot, send } = setup([listed('claude-opus-4-8', ['low', 'medium', 'high'])])
  bot.agent = 'cursor'
  bot.launch = { model: 'claude-opus-4-8', options: { effort: 'high' } }
  await send({ model: 'claude-opus-4-8-thinking-low' })
  expect(chats.get(DOCS_REQUEST)).toEqual({
    model: 'claude-opus-4-8-thinking-low',
    effort: 'high',
    permissionMode: 'ask'
  })
  expect(bot.launch).toEqual({ model: 'claude-opus-4-8', options: { effort: 'high' } })
})

test('a saved Cursor thinking alias keeps its thinking when explicit effort overrides implied', async () => {
  const { bot, send } = setup([listed('claude-opus-4-8', ['low', 'medium', 'high'])])
  bot.agent = 'cursor'
  bot.launch = { model: 'claude-opus-4-8-thinking-low', options: { effort: 'high' } }
  await send({ model: 'claude-opus-4-8-thinking-low' })
  expect(chats.get(DOCS_REQUEST)).toEqual({
    model: 'claude-opus-4-8-thinking-low',
    effort: 'high',
    permissionMode: 'ask'
  })
})

test('a Cursor alias still implies its effort without a saved explicit effort', async () => {
  const { bot, send } = setup([listed('gpt-5.3-codex', ['low', 'medium', 'high'])])
  bot.agent = 'cursor'
  bot.launch = { model: 'gpt-5.3-codex' }
  await send({ model: 'gpt-5.3-codex-low' })
  expect(chats.get(DOCS_REQUEST)).toEqual({
    model: 'gpt-5.3-codex-low',
    permissionMode: 'ask'
  })
})

test('a saved Cursor explicit effort beats the saved model implied effort', async () => {
  const { bot, send } = setup([listed('gpt-5.3-codex', ['low', 'medium', 'high'])])
  bot.agent = 'cursor'
  bot.launch = { model: 'gpt-5.3-codex-low', options: { effort: 'high' } }
  await send({ model: 'gpt-5.3-codex' })
  expect(chats.get(DOCS_REQUEST)).toEqual({
    model: 'gpt-5.3-codex',
    effort: 'high',
    permissionMode: 'ask'
  })
})

test('a Cursor model implied effort beats the saved model implied effort', async () => {
  const { bot, send } = setup([
    { ...listed('gpt-5.3-codex', ['low', 'high', 'extra-high']), supportsFastMode: true }
  ])
  bot.agent = 'cursor'
  bot.launch = { model: 'gpt-5.3-codex-low' }
  await send({ model: 'gpt-5.3-codex-xhigh-fast' })
  expect(chats.get(DOCS_REQUEST)).toEqual({
    model: 'gpt-5.3-codex-xhigh-fast',
    fastMode: 'true',
    permissionMode: 'ask'
  })
})

test('a Cursor Fast alias overrides saved false for this chat only', async () => {
  const { bot, send } = setup([
    { ...listed('gpt-5.3-codex', ['high', 'extra-high']), supportsFastMode: true }
  ])
  bot.agent = 'cursor'
  bot.launch = {
    model: 'gpt-5.3-codex',
    options: { effort: 'extra-high', fastMode: 'false' }
  }
  await send({ model: 'gpt-5.3-codex-xhigh-fast' })
  expect(chats.get(DOCS_REQUEST)).toEqual({
    model: 'gpt-5.3-codex-xhigh-fast',
    fastMode: 'true',
    permissionMode: 'ask'
  })
  expect(bot.launch).toEqual({
    model: 'gpt-5.3-codex',
    options: { effort: 'extra-high', fastMode: 'false' }
  })
})

test('a Cursor base model does not enable Fast without an explicit source', async () => {
  const { bot, send } = setup([
    { ...listed('gpt-5.3-codex', ['high', 'extra-high']), supportsFastMode: true }
  ])
  bot.agent = 'cursor'
  bot.launch = { model: 'gpt-5.3-codex', options: { effort: 'high' } }
  await send({ model: 'gpt-5.3-codex' })
  expect(chats.get(DOCS_REQUEST)).toEqual({
    model: 'gpt-5.3-codex',
    effort: 'high',
    permissionMode: 'ask'
  })
})

test.each([undefined, false])(
  'a Cursor Fast variant is refused when verified Fast is %s',
  async (supportsFastMode) => {
    const model = listed('gpt-5.3-codex', ['high', 'extra-high'])
    const { bot, db, send } = setup([
      supportsFastMode === undefined ? model : { ...model, supportsFastMode }
    ])
    bot.agent = 'cursor'
    await expect(send({ model: 'gpt-5.3-codex-xhigh-fast' })).rejects.toMatchObject({
      code: 'invalid_argument'
    })
    expect(chats.size).toBe(0)
    expect(db.db.prepare('SELECT message_id FROM bot_requests').all()).toEqual([])
  }
)

test('a saved Cursor Fast default is dropped when verified Fast is unavailable', async () => {
  const { bot, send } = setup([listed('gpt-5.3-codex', ['high', 'extra-high'])])
  bot.agent = 'cursor'
  bot.launch = { model: 'gpt-5.3-codex', options: { fastMode: 'true' } }
  await send({ model: 'gpt-5.3-codex' })
  expect(chats.get(DOCS_REQUEST)).toEqual({ model: 'gpt-5.3-codex', permissionMode: 'ask' })
})

test('a refused structured host lookup closes the unused request chat and preserves its error', async () => {
  const { db, send } = setup([listed('gpt-5.5', ['high'])])
  const lookupError = new Error('structured host unavailable')
  refuseStructuredHostAfterChatCreation(lookupError)
  await expect(send({ model: 'gpt-5.5' })).rejects.toBe(lookupError)
  expect(createdSessions).toHaveLength(1)
  expect(closeBotSession).toHaveBeenCalledWith(createdSessions[0], 'bot-request-refused')
  expect(db.db.prepare('SELECT message_id FROM bot_requests').all()).toEqual([])
})

test('a failed cleanup does not mask a refused structured host lookup', async () => {
  const { db, send } = setup([listed('gpt-5.5', ['high'])])
  const lookupError = new Error('structured host unavailable')
  const closeError = new Error('close failed')
  refuseStructuredHostAfterChatCreation(lookupError)
  closeBotSession.mockRejectedValueOnce(closeError)
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  await expect(send({ model: 'gpt-5.5' })).rejects.toBe(lookupError)
  expect(createdSessions).toHaveLength(1)
  expect(closeBotSession).toHaveBeenCalledWith(createdSessions[0], 'bot-request-refused')
  expect(warn).toHaveBeenCalledWith(
    '[bots] could not close an unused request conversation',
    closeError
  )
  expect(db.db.prepare('SELECT message_id FROM bot_requests').all()).toEqual([])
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

test('a failed validation returns the mail admitted by an overlapping identical send', async () => {
  const { db, prepareSaved, send } = setup([listed('gpt-5.5', ['high'])])
  const reading = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  prepareSaved.mockImplementationOnce(async () => {
    reading.resolve()
    await finish.promise
    return { origin: 'unknown' }
  })
  const requested = { model: 'gpt-5.5' }
  const validating = send(requested)
  try {
    await Promise.race([reading.promise, validating])
    expect(db.db.prepare('SELECT message_id FROM bot_requests').all()).toEqual([])
    const admitted = await send(requested)
    const rows = db.db.prepare('SELECT message_id FROM bot_requests').all()
    expect(rows).toHaveLength(1)
    const id = rows[0]?.message_id
    expect(typeof id).toBe('string')
    expect(admitted).toMatchObject({ message: { id, subject: 'Review' } })
    finish.resolve()
    await expect(validating).resolves.toMatchObject({
      message: { id, subject: 'Review' },
      duplicate: true
    })
    expect(db.db.prepare('SELECT message_id FROM bot_requests').all()).toEqual(rows)
  } finally {
    finish.resolve()
    await validating.catch(() => undefined)
  }
})

test('a pending handoff returns a retryable refusal and can be retried after target recheck fails', async () => {
  const { bot, bots, db, prepareSaved, send } = setup()
  prepareSaved.mockImplementation(async ({ agent }) => ({
    origin: 'probe',
    fetchedAt: 1,
    models: agent === 'codex' ? [listed('gpt-5.5', ['high'])] : [listed('sonnet', ['high'])]
  }))
  const requests = db.db.prepare('SELECT message_id FROM bot_requests')
  const messages = db.db.prepare('SELECT id FROM messages')
  const naming = Promise.withResolvers<string>()
  const finish = Promise.withResolvers<void>()
  setUserConversationName.mockImplementationOnce(async (id) => {
    naming.resolve(id)
    await finish.promise
  })
  const requested = { model: 'gpt-5.5' }
  const first = send(requested)
  try {
    const unused = await Promise.race([naming.promise, first])
    expect(typeof unused).toBe('string')
    await expect(send(requested)).rejects.toMatchObject({
      code: 'delivery_in_progress',
      data: { effectsApplied: false, retryable: true }
    })
    expect(requests.all()).toEqual([])
    expect(messages.all()).toEqual([])
    bots[1] = { ...bot, agent: 'claude' }
    finish.resolve()
    await expect(first).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringContaining('changed its agent or workspace')
    })
    expect(closeBotSession).toHaveBeenCalledWith(unused, 'bot-request-refused')
    expect(requests.all()).toEqual([])
    expect(messages.all()).toEqual([])
    await expect(send(requested)).rejects.toMatchObject({
      code: 'invalid_argument',
      message: expect.stringContaining('Model "gpt-5.5" is not available for claude')
    })
    expect(requests.all()).toEqual([])
    expect(messages.all()).toEqual([])
    bots[1] = bot
    const admitted = await send(requested)
    const rows = messages.all()
    expect(rows).toHaveLength(1)
    const id = rows[0]?.id
    expect(typeof id).toBe('string')
    expect(admitted).toMatchObject({ message: { id, subject: 'Review' } })
    await expect(send(requested)).resolves.toMatchObject({
      message: { id, subject: 'Review' },
      duplicate: true
    })
    expect(requests.all()).toEqual([{ message_id: id }])
    expect(messages.all()).toEqual(rows)
  } finally {
    finish.resolve()
    await first.catch(() => undefined)
  }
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
