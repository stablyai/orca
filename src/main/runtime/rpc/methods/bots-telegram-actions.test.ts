// `orca telegram` from the request the CLI sends to the calls Telegram gets: the real dispatcher, caller
// check, host and Bot API client, against the fake Telegram server.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BotSchema, type Bot, type BotMember } from '../../../../shared/bot-types'
import { BOT_TELEGRAM_ACTION_METHOD_NAMES } from '../../../../shared/telegram-actions-contract'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { FakeTelegramServer } from '../../../telegram/__tests__/fake-telegram-server'
import { TelegramCredentialStore } from '../../../telegram/telegram-credential-store'
import { TelegramHostService } from '../../../telegram/telegram-host-service'
import { TelegramStateStore } from '../../../telegram/telegram-state-store'
import { RpcDispatcher } from '../dispatcher'
import { telegramRpc } from './bots-telegram'
import { BOT_TELEGRAM_ACTION_METHODS } from './bots-telegram-actions'
import { createOrchestrationRpcHarness } from './orchestration/rpc-test-harness'

const SCOUT = '777001'
const SCOUT_TOKEN = `${SCOUT}:TEST_ONLY_scout_${'a'.repeat(20)}`
const RELAY = '888002'
const RELAY_TOKEN = `${RELAY}:TEST_ONLY_relay_${'b'.repeat(20)}`

const OWNER = 5001
const SAM = 6001

const BOT_CHAT = '55555555-5555-4555-8555-555555555555'
const PROJECT_CHAT = '66666666-6666-4666-8666-666666666666'
const BOT_HOME = folderWorkspaceKey('ws-scout')

const member = (id: string, name: string, more: Partial<BotMember> = {}): BotMember => ({
  id,
  name,
  source: 'telegram',
  workspaceId: SCOUT,
  ...more
})

describe('orca telegram RPCs', () => {
  const harness = createOrchestrationRpcHarness()
  let dir: string
  let fake: FakeTelegramServer
  let credentials: TelegramCredentialStore
  let host: TelegramHostService
  let dispatcher: RpcDispatcher
  let runtime: ReturnType<typeof harness.setup>['runtime']
  let bot: Bot

  const startHost = async () => {
    host = new TelegramHostService({
      userDataPath: dir,
      getBots: () => [bot],
      seam: () => null,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no inbound turn starts here.
      host: () => ({}) as never,
      replyJournal: () => null,
      credentialStore: credentials,
      stateStore: new TelegramStateStore(join(dir, 'state.json')),
      isEnabled: () => true,
      apiBaseUrl: fake.baseUrl
    })
    await host.start()
    runtime.telegramHost = host
  }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'orca-tg-actions-'))
    fake = new FakeTelegramServer()
    for (const [token, id] of [
      [SCOUT_TOKEN, SCOUT],
      [RELAY_TOKEN, RELAY]
    ] as const) {
      fake.registerBot(token, { id: Number(id), is_bot: true, first_name: 'Scout' })
    }
    await fake.start()
    bot = BotSchema.parse({
      id: 'bot-scout',
      name: 'Scout',
      hostId: 'local',
      folder: 'scout',
      folderWorkspaceId: 'ws-scout',
      agent: 'claude',
      avatar: null,
      paused: false,
      notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
      members: [
        member(String(SAM), 'Sam'),
        member('-1009', 'Launch', { kind: 'group' }),
        member('6002', 'Other link', { workspaceId: RELAY }),
        member('6003', 'No link', { workspaceId: undefined }),
        member('6004', 'Slack person', { source: 'slack' })
      ],
      telegramBots: [{ telegramBotId: SCOUT, botUsername: 'scout_bot' }],
      slack: null,
      linear: null,
      github: null,
      createdAt: 1,
      updatedAt: 1
    })
    credentials = new TelegramCredentialStore(join(dir, 'bots.enc'))
    await credentials.saveBot({
      telegramBotId: SCOUT,
      botToken: SCOUT_TOKEN,
      botUsername: 'scout_bot',
      botId: 'bot-scout',
      ownerUserId: String(OWNER),
      ownerName: 'Maya Lin',
      ownerUsername: 'mayalin',
      canReadAllGroupMessages: true
    })
    ;({ runtime } = harness.setup(false))
    vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue()
    vi.spyOn(runtime.bots, 'enabled').mockReturnValue(true)
    vi.spyOn(runtime.bots, 'list').mockImplementation(() => [bot])
    await startHost()
    await host.stateStore.recordPerson(SCOUT, {
      userId: String(SAM),
      name: 'Sam',
      username: 'sam'
    })
    await host.stateStore.recordPerson(SCOUT, {
      userId: '9009',
      name: 'Stranger',
      username: 'stranger'
    })
    const chat = (sessionId: string, workspaceId: string) => ({
      sessionId,
      location: { executionHostId: 'local', workspaceId },
      lease: {
        unreconciled: false,
        handoffStage: null,
        claimStatus: 'live',
        ownerProcess: {}
      }
    })
    const chats = new Map([
      [BOT_CHAT, chat(BOT_CHAT, BOT_HOME)],
      [PROJECT_CHAT, chat(PROJECT_CHAT, 'repo::/tmp/project')]
    ])
    const store = {
      getConversation: (id: string) => chats.get(id) ?? null,
      listConversations: () => [...chats.values()],
      requireWritableRecord: (id: string) => chats.get(id),
      getVisibleSessionTabIndex: () => null
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the caller check reads only these records.
    setStructuredAgentSessionHost({ deps: { store } } as never)
    dispatcher = new RpcDispatcher({ runtime, methods: BOT_TELEGRAM_ACTION_METHODS })
  })

  afterEach(async () => {
    setStructuredAgentSessionHost(null)
    host.stop()
    await host.stateStore.flush()
    await fake.close()
    harness.cleanup()
    vi.restoreAllMocks()
    await rm(dir, { recursive: true, force: true })
  })

  type Method = (typeof BOT_TELEGRAM_ACTION_METHOD_NAMES)[number]

  const send = (method: Method, params: unknown, sessionId: string | null = BOT_CHAT) =>
    dispatcher.dispatch({
      id: 'r1',
      authToken: 'test',
      method,
      params,
      ...(sessionId ? { orchestrationCompatibilityEvidence: { agentSessionId: sessionId } } : {})
    })

  const result = async (method: Method, params: unknown): Promise<unknown> => {
    const answer = await send(method, params)
    if (!answer.ok) {
      throw new Error(`${answer.error.code}: ${answer.error.message}`)
    }
    return answer.result
  }

  const refusal = async (method: Method, params: unknown, sessionId?: string | null) => {
    const answer = await send(method, params, sessionId)
    return answer.ok ? `allowed: ${JSON.stringify(answer.result)}` : answer.error
  }

  /** What reached Telegram, without the poller's own calls. */
  const calls = () =>
    fake.recordedCalls
      .filter(({ method }) => !['getUpdates', 'getMe', 'setMySettings'].includes(method))
      .map(({ method, body }) => ({ method, ...body }))

  const VALID: Record<Method, unknown> = {
    'bots.telegram.post': { text: 'hi' },
    'bots.telegram.find': {}
  }

  it.each(BOT_TELEGRAM_ACTION_METHOD_NAMES)(
    '%s acts only for a bot chat this host verified',
    async (method) => {
      // No session, a chat outside the bot's home, and a session this host doesn't have.
      for (const sessionId of [null, PROJECT_CHAT]) {
        expect(await refusal(method, VALID[method], sessionId)).toMatchObject({
          code: 'not_a_bot_session'
        })
      }
      const unknown = await send(method, VALID[method], '77777777-7777-4777-8777-777777777777')
      expect(unknown.ok).toBe(false)
      expect(calls()).toEqual([])
    }
  )

  it('lets a look-around run read and refuses its posts', async () => {
    vi.spyOn(runtime.lookAround, 'botOfLook').mockReturnValue('bot-scout')
    expect((await send('bots.telegram.find', {})).ok).toBe(true)
    expect(await refusal('bots.telegram.post', { text: 'hi' })).toMatchObject({
      code: 'look_around_reads_only'
    })
  })

  it.each([
    [undefined, OWNER],
    ['owner', OWNER],
    ['@MayaLin', OWNER],
    [String(SAM), SAM],
    ['@sam', SAM],
    ['sam', SAM],
    [`telegram:${SAM}`, SAM],
    [`telegram:${SCOUT}/${SAM}`, SAM]
  ])('posts to %s', async (target, chatId) => {
    expect(await result('bots.telegram.post', { target, text: 'hi' })).toMatchObject({
      ref: `telegram:${SCOUT}/${chatId}:1000`,
      chatId,
      messageId: 1000
    })
    expect(calls()).toMatchObject([{ method: 'sendMessage', chat_id: chatId, text: 'hi' }])
  })

  it('knows the owner by the username last seen, not the one they claimed the link with', async () => {
    await host.stateStore.recordPerson(SCOUT, {
      userId: String(OWNER),
      name: 'Maya Lin',
      username: 'maya_new'
    })
    expect(await result('bots.telegram.post', { target: '@maya_new', text: 'hi' })).toMatchObject({
      chatId: OWNER
    })
    expect(await refusal('bots.telegram.post', { target: '@mayalin', text: 'hi' })).toMatchObject({
      code: 'connector_refused'
    })
  })

  it.each([
    ['a person on another link', '6002'],
    ['a grant with no link', '6003'],
    ['a Slack person with a numeric id', '6004'],
    ['a person seen but not allowed', '9009'],
    ['their username', '@stranger'],
    ['a public channel', '@some_channel'],
    ['a chat no one knows', '123456'],
    ['this person through a link the bot lacks', `telegram:${RELAY}/${OWNER}`]
  ])('refuses %s', async (_who, target) => {
    const targets = /^\d/.test(target) ? [target, `telegram:${target}`] : [target]
    for (const each of targets) {
      expect(await refusal('bots.telegram.post', { target: each, text: 'hi' })).toMatchObject({
        code: 'connector_refused'
      })
    }
    expect(calls()).toEqual([])
  })

  it('writes to no one until the link is claimed, or with another bot’s token', async () => {
    for (const change of [
      { ownerUserId: undefined },
      { ownerUserId: String(OWNER), botId: 'bot-other' }
    ]) {
      await host.updateBotMetadata(SCOUT, change)
      for (const target of [undefined, String(SAM)]) {
        expect(await refusal('bots.telegram.post', { target, text: 'hi' })).toMatchObject({
          code: 'connector_not_connected'
        })
      }
    }
    expect(calls()).toEqual([])
  })

  it('refuses a person two links reach until the ref names one', async () => {
    bot.telegramBots = [...bot.telegramBots!, { telegramBotId: RELAY, botUsername: 'relay_bot' }]
    await host.attachBot({
      telegramBotId: RELAY,
      botToken: RELAY_TOKEN,
      botUsername: 'relay_bot',
      botId: 'bot-scout',
      ownerUserId: String(OWNER),
      canReadAllGroupMessages: true,
      updatedAt: '2026-01-01T00:00:00.000Z'
    })
    expect(
      await refusal('bots.telegram.post', { target: `telegram:${OWNER}:7`, text: 'hi' })
    ).toMatchObject({
      code: 'connector_invalid_request',
      message: expect.stringContaining(`telegram:${SCOUT}/${OWNER} or telegram:${RELAY}/${OWNER}`)
    })
    await result('bots.telegram.post', { target: `telegram:${RELAY}/${OWNER}`, text: 'hi' })
    expect(fake.recordedCalls.filter(({ method }) => method === 'sendMessage')).toMatchObject([
      { token: RELAY_TOKEN, body: { chat_id: OWNER } }
    ])
  })

  it('posts to no one removed while the Telegram host was starting', async () => {
    vi.spyOn(telegramRpc, 'withHost').mockImplementationOnce(async (_context, act) => {
      bot = { ...bot, members: [] }
      return act(host)
    })
    expect(await refusal('bots.telegram.post', { target: '@sam', text: 'hi' })).toMatchObject({
      code: 'connector_refused'
    })
    expect(calls()).toEqual([])
  })

  it('replies to the message and posts in the topic a ref names', async () => {
    // A DM's own answers never quote; a reply the bot asks for does, and fails if its message is gone.
    const ref = `telegram:${SCOUT}/${OWNER}`
    await result('bots.telegram.post', { target: `${ref}:7`, text: 'hi' })
    expect(
      await result('bots.telegram.post', { target: `${ref}:topic:12:8`, text: 'hi' })
    ).toMatchObject({ ref: `${ref}:topic:12:1001`, threadId: 12 })
    const sent = { method: 'sendMessage', chat_id: OWNER, text: 'hi', parse_mode: 'HTML' }
    const link_preview_options = { is_disabled: true }
    expect(calls()).toEqual([
      { ...sent, link_preview_options, reply_parameters: { message_id: 7 } },
      {
        ...sent,
        link_preview_options,
        reply_parameters: { message_id: 8 },
        message_thread_id: 12
      }
    ])
  })

  it('refuses a text or a table too long for one message', async () => {
    const table = `| id | ${'h'.repeat(2_000)} |\n| --- | --- |\n${'| 1 | x |\n'.repeat(200)}`
    for (const text of ['x'.repeat(4_097), table]) {
      expect(await refusal('bots.telegram.post', { text })).toMatchObject({
        code: 'connector_invalid_request'
      })
    }
    expect(calls()).toEqual([])
  })

  it('says a post whose answer was lost may have gone, and never shows the token', async () => {
    const fault = { status: 500, errorCode: 500, description: `boom bot${SCOUT_TOKEN}` }
    fake.injectNextError(SCOUT_TOKEN, 'sendMessage', { ...fault, drop: true })
    fake.injectNextError(SCOUT_TOKEN, 'sendMessage', fault)
    fake.injectNextError(SCOUT_TOKEN, 'sendMessage', { ...fault, status: 200, errorCode: 200 })
    fake.injectNextError(SCOUT_TOKEN, 'sendMessage', { ...fault, status: 400, errorCode: 400 })
    fake.injectNextError(SCOUT_TOKEN, 'sendMessage', { ...fault, status: 401, errorCode: 401 })
    const answers = [
      await refusal('bots.telegram.post', { text: 'hi' }),
      await refusal('bots.telegram.post', { text: 'hi' }),
      await refusal('bots.telegram.post', { text: 'hi' }),
      await refusal('bots.telegram.post', { text: 'hi' }),
      await refusal('bots.telegram.post', { text: 'hi' })
    ]
    expect(answers).toMatchObject([
      { code: 'connector_post_unknown' },
      { code: 'connector_post_unknown' },
      { code: 'connector_post_unknown' },
      { code: 'connector_refused' },
      { code: 'connector_not_connected' }
    ])
    const found = await result('bots.telegram.find', {})
    expect(JSON.stringify([...answers, found])).not.toContain('TEST_ONLY')
  })

  it('finds only whom it can write to', async () => {
    expect(await result('bots.telegram.find', {})).toEqual({
      matches: [
        {
          ref: `telegram:${SCOUT}/${OWNER}`,
          label: 'Maya Lin (@mayalin, owner)',
          kind: 'owner',
          username: 'mayalin'
        },
        {
          ref: `telegram:${SCOUT}/${SAM}`,
          label: 'Sam (@sam)',
          kind: 'member',
          username: 'sam'
        }
      ]
    })
    expect(await result('bots.telegram.find', { query: '@SAM' })).toMatchObject({
      matches: [{ label: 'Sam (@sam)' }]
    })
  })
})
