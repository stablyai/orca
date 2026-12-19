// `orca telegram` from the request the CLI sends to the calls Telegram gets: the real dispatcher, caller
// check, host and Bot API client, against the fake Telegram server.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BotSchema, type Bot, type BotMember } from '../../../../shared/bot-types'
import { BOT_TELEGRAM_ACTION_METHOD_NAMES } from '../../../../shared/telegram-actions-contract'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { FakeTelegramServer } from '../../../telegram/__tests__/fake-telegram-server'
import { TelegramApiError } from '../../../telegram/telegram-api-types'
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
const ALLOWED_GROUP = -1009
const SEEN_GROUP = -1008

const BOT_CHAT = '55555555-5555-4555-8555-555555555555'
const PROJECT_CHAT = '66666666-6666-4666-8666-666666666666'
const BOT_HOME = folderWorkspaceKey('ws-scout')

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 1])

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
        member(String(ALLOWED_GROUP), 'Launch', { kind: 'group' }),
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
    await host.stateStore.recordGroupChat(SCOUT, SEEN_GROUP)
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
    'bots.telegram.attach': { file: { path: '/nope', name: 'nope' } },
    'bots.telegram.react': { ref: `telegram:${SCOUT}/${OWNER}:7`, emoji: '👍' },
    'bots.telegram.edit': { ref: `telegram:${SCOUT}/${OWNER}:7`, text: 'hi' },
    'bots.telegram.delete': { ref: `telegram:${SCOUT}/${OWNER}:7` },
    'bots.telegram.pin': { ref: `telegram:${SCOUT}/${OWNER}:7` },
    'bots.telegram.check': {},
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

  it('lets a look-around run read and refuses its writes', async () => {
    vi.spyOn(runtime.lookAround, 'botOfLook').mockReturnValue('bot-scout')
    for (const method of BOT_TELEGRAM_ACTION_METHOD_NAMES) {
      const answer = await send(method, VALID[method])
      const reads = method === 'bots.telegram.check' || method === 'bots.telegram.find'
      expect(answer.ok ? 'ok' : answer.error.code, method).toBe(
        reads ? 'ok' : 'look_around_reads_only'
      )
    }
  })

  it.each([
    [undefined, OWNER],
    ['owner', OWNER],
    ['@MayaLin', OWNER],
    [String(SAM), SAM],
    ['@sam', SAM],
    ['sam', SAM],
    [`telegram:${SAM}`, SAM],
    [`telegram:${SCOUT}/${SAM}`, SAM],
    [String(ALLOWED_GROUP), ALLOWED_GROUP],
    ['Launch', ALLOWED_GROUP]
  ])('posts to %s', async (target, chatId) => {
    expect(await result('bots.telegram.post', { target, text: 'hi' })).toMatchObject({
      ref: `telegram:${SCOUT}/${chatId}:1000`,
      chatId,
      messageId: 1000
    })
    expect(calls()).toMatchObject([{ method: 'sendMessage', chat_id: chatId, text: 'hi' }])
  })

  it.each([
    ['a person on another link', '6002'],
    ['a grant with no link', '6003'],
    ['a Slack person with a numeric id', '6004'],
    ['a person seen but not allowed', '9009'],
    ['their username', '@stranger'],
    ['a public channel', '@some_channel'],
    ['a group the bot was only messaged in', String(SEEN_GROUP)],
    ['a chat no one knows', '123456'],
    ['this person through a link the bot lacks', `${RELAY}/${OWNER}`]
  ])('reaches no verb at %s', async (_who, id) => {
    const targets = id.startsWith('@')
      ? [id]
      : [`telegram:${id}`, ...(id.includes('/') ? [] : [id])]
    for (const target of targets) {
      expect(await refusal('bots.telegram.post', { target, text: 'hi' })).toMatchObject({
        code: 'connector_refused'
      })
      // `check` too: asking Telegram about any chat would be a lookup for chats that aren't the owner's.
      expect(await refusal('bots.telegram.check', { target })).toMatchObject({
        code: 'connector_refused'
      })
    }
    if (!id.startsWith('@')) {
      const ref = `telegram:${id}:7`
      for (const [method, more] of [
        ['bots.telegram.react', { emoji: '👍' }],
        ['bots.telegram.edit', { text: 'hi' }],
        ['bots.telegram.delete', {}],
        ['bots.telegram.pin', {}]
      ] as const) {
        expect(await refusal(method, { ref, ...more }), method).toMatchObject({
          code: 'connector_refused'
        })
      }
    }
    expect(calls()).toEqual([])
  })

  it('writes to no one until the link is claimed, or with another bot’s token', async () => {
    await host.updateBotMetadata(SCOUT, { ownerUserId: undefined })
    expect(await refusal('bots.telegram.post', { target: String(SAM), text: 'hi' })).toMatchObject({
      code: 'connector_not_connected'
    })
    expect(await result('bots.telegram.check', {})).toMatchObject({
      bots: [{ telegramBotId: SCOUT, connected: true, claimed: false }]
    })
    await host.updateBotMetadata(SCOUT, { ownerUserId: String(OWNER), botId: 'bot-other' })
    expect(await refusal('bots.telegram.post', { text: 'hi' })).toMatchObject({
      code: 'connector_not_connected'
    })
    expect(calls()).toEqual([])
  })

  it('refuses a chat two links reach until the ref names one', async () => {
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

  it('replies to a message ref, in a DM too, and posts in a topic', async () => {
    // A DM's own answers never quote; a reply the bot asks for does, and fails if its message is gone.
    await result('bots.telegram.post', { target: `telegram:${SCOUT}/${OWNER}:7`, text: 'hi' })
    const inTopic = await result('bots.telegram.post', {
      target: `telegram:${SCOUT}/${ALLOWED_GROUP}:topic:12:8`,
      text: 'hi'
    })
    await result('bots.telegram.post', { text: 'hi', topic: 12 })
    // General is a forum's topic 1, which Telegram refuses by number.
    await result('bots.telegram.post', { target: 'Launch', text: 'hi', topic: 1 })
    expect(inTopic).toMatchObject({
      ref: `telegram:${SCOUT}/${ALLOWED_GROUP}:topic:12:1001`,
      threadId: 12
    })
    expect(
      calls().map(({ chat_id, reply_parameters, message_thread_id }: Record<string, unknown>) => ({
        chat_id,
        reply_parameters,
        message_thread_id
      }))
    ).toEqual([
      { chat_id: OWNER, reply_parameters: { message_id: 7 }, message_thread_id: undefined },
      { chat_id: ALLOWED_GROUP, reply_parameters: { message_id: 8 }, message_thread_id: 12 },
      { chat_id: OWNER, reply_parameters: undefined, message_thread_id: 12 },
      { chat_id: ALLOWED_GROUP, reply_parameters: undefined, message_thread_id: undefined }
    ])
    expect(
      await refusal('bots.telegram.post', {
        target: `telegram:${SCOUT}/${ALLOWED_GROUP}:topic:12`,
        text: 'hi',
        topic: 13
      })
    ).toMatchObject({ code: 'connector_invalid_request' })
  })

  it('posts long words and files as messages of their own, each with its ref', async () => {
    const photo = join(dir, 'chart.png')
    const report = join(dir, 'report.txt')
    await writeFile(photo, PNG)
    await writeFile(report, 'all good')
    const posted = await result('bots.telegram.post', {
      target: `telegram:${SCOUT}/${ALLOWED_GROUP}:8`,
      text: 'word '.repeat(1_500),
      files: [
        { path: photo, name: 'chart.png' },
        { path: report, name: 'report.txt' }
      ]
    })
    expect(posted).toMatchObject({
      ref: `telegram:${SCOUT}/${ALLOWED_GROUP}:1000`,
      more: [`telegram:${SCOUT}/${ALLOWED_GROUP}:1001`],
      files: [
        { name: 'chart.png', ref: `telegram:${SCOUT}/${ALLOWED_GROUP}:1002` },
        { name: 'report.txt', ref: `telegram:${SCOUT}/${ALLOWED_GROUP}:1003` }
      ]
    })
    expect(
      calls().map(({ method, reply_parameters }: Record<string, unknown>) => [
        method,
        reply_parameters
      ])
    ).toEqual([
      ['sendMessage', { message_id: 8 }],
      ['sendMessage', undefined],
      ['sendPhoto', undefined],
      ['sendDocument', undefined]
    ])
  })

  it('posts nothing when a file is missing, and says what is up when a later one fails', async () => {
    const report = join(dir, 'report.txt')
    await writeFile(report, 'all good')
    const missing = { path: join(dir, 'gone.txt'), name: 'gone.txt' }
    const files = [{ path: report, name: 'report.txt' }]
    expect(
      await refusal('bots.telegram.post', { text: 'hi', files: [...files, missing] })
    ).toMatchObject({ code: 'connector_invalid_request' })
    expect(calls()).toEqual([])

    fake.injectNextError(SCOUT_TOKEN, 'sendDocument', {
      status: 429,
      errorCode: 429,
      description: 'Too Many Requests: retry after 9',
      retryAfterSec: 9
    })
    expect(await refusal('bots.telegram.post', { text: 'hi', files })).toMatchObject({
      code: 'connector_unavailable',
      message: expect.stringContaining(`telegram:${SCOUT}/${OWNER}:1000`)
    })
  })

  /** Runs `change` once Telegram has the post's first message, before its answer gets back. */
  const afterFirstMessage = (change: () => unknown) => {
    const client = host.getClient(SCOUT)!
    const sendMessage = client.sendMessage.bind(client)
    vi.spyOn(client, 'sendMessage').mockImplementationOnce(async (message) => {
      const sent = await sendMessage(message)
      await change()
      return sent
    })
  }

  it('sends no more of a post once its chat or its link is taken away', async () => {
    const text = `${'a'.repeat(4_000)}\n${'b'.repeat(4_000)}`
    afterFirstMessage(() => (bot = { ...bot, members: [] }))
    expect(await refusal('bots.telegram.post', { target: '@sam', text })).toMatchObject({
      code: 'connector_refused',
      message: expect.stringContaining(`telegram:${SCOUT}/${SAM}:1000`)
    })
    afterFirstMessage(() => host.detachBot(SCOUT))
    expect(await refusal('bots.telegram.post', { text })).toMatchObject({
      code: 'connector_not_connected',
      message: expect.stringContaining(`telegram:${SCOUT}/${OWNER}:1001`)
    })
    expect(calls().map(({ method }) => method)).toEqual(['sendMessage', 'sendMessage'])
    // That message landed after the link's records were purged, so they stay gone.
    const poster = { telegramBotId: SCOUT, botId: 'bot-scout', ownerUserId: String(OWNER) }
    expect(await host.stateStore.posted.has(poster, OWNER, 1001)).toBe(false)
  })

  it('sends no second try of a file or an edit once its chat is taken away', async () => {
    const photo = join(dir, 'chart.png')
    await writeFile(photo, PNG)
    const file = { path: photo, name: 'chart.png' }
    const ref = `telegram:${SCOUT}/${SAM}:1000`
    expect(await result('bots.telegram.attach', { target: '@sam', file })).toMatchObject({ ref })
    const client = host.getClient(SCOUT)!
    const { members } = bot
    const refuseAs = (method: string, description: string) => async () => {
      bot = { ...bot, members: [] }
      throw new TelegramApiError({ method, httpStatus: 400, description })
    }
    vi.spyOn(client, 'sendPhoto').mockImplementationOnce(
      refuseAs('sendPhoto', 'Bad Request: PHOTO_INVALID_DIMENSIONS')
    )
    expect(await refusal('bots.telegram.attach', { target: '@sam', file })).toMatchObject({
      code: 'connector_refused'
    })
    for (const description of ["can't parse entities", 'there is no text in the message to edit']) {
      bot = { ...bot, members }
      vi.spyOn(client, 'editMessageText').mockImplementationOnce(
        refuseAs('editMessageText', `Bad Request: ${description}`)
      )
      expect(await refusal('bots.telegram.edit', { ref, text: 'new' })).toMatchObject({
        code: 'connector_refused'
      })
    }
    expect(calls().map(({ method }) => method)).toEqual(['sendPhoto'])
  })

  it('acts on no chat taken away while the Telegram host was starting', async () => {
    const { members } = bot
    const ref = `telegram:${SCOUT}/${SAM}:7`
    for (const [method, more] of [
      ['bots.telegram.react', { emoji: '👍' }],
      ['bots.telegram.pin', {}]
    ] as const) {
      bot = { ...bot, members }
      vi.spyOn(telegramRpc, 'withHost').mockImplementationOnce(async (_context, act) => {
        bot = { ...bot, members: [] }
        return act(host)
      })
      expect(await refusal(method, { ref, ...more })).toMatchObject({ code: 'connector_refused' })
    }
    expect(calls()).toEqual([])
  })

  it('deletes nothing once its chat is taken away while it looks up the post', async () => {
    const ref = `telegram:${SCOUT}/${SAM}:1000`
    expect(await result('bots.telegram.post', { target: '@sam', text: 'hi' })).toMatchObject({
      ref
    })
    const { posted } = host.stateStore
    const has = posted.has.bind(posted)
    vi.spyOn(posted, 'has').mockImplementationOnce(async (...message) => {
      bot = { ...bot, members: [] }
      return has(...message)
    })
    expect(await refusal('bots.telegram.delete', { ref })).toMatchObject({
      code: 'connector_refused'
    })
    expect(calls().map(({ method }) => method)).toEqual(['sendMessage'])
  })

  it('posts nothing when a table would take thousands of messages', async () => {
    const table = `| id | ${'h'.repeat(9_000)} |\n| --- | --- |\n${'| 1 | x |\n'.repeat(500)}`
    expect(await refusal('bots.telegram.post', { text: table })).toMatchObject({
      code: 'connector_invalid_request'
    })
    expect(calls()).toEqual([])
  })

  it('says a post whose answer was lost may have gone, and never shows the token', async () => {
    const fault = { status: 500, errorCode: 500, description: `boom bot${SCOUT_TOKEN}` }
    fake.injectNextError(SCOUT_TOKEN, 'sendMessage', { ...fault, drop: true })
    fake.injectNextError(SCOUT_TOKEN, 'sendMessage', fault)
    fake.injectNextError(SCOUT_TOKEN, 'sendMessage', { ...fault, status: 400, errorCode: 400 })
    fake.injectNextError(SCOUT_TOKEN, 'sendMessage', { ...fault, status: 401, errorCode: 401 })
    const answers = [
      await refusal('bots.telegram.post', { text: 'hi' }),
      await refusal('bots.telegram.post', { text: 'hi' }),
      await refusal('bots.telegram.post', { text: 'hi' }),
      await refusal('bots.telegram.post', { text: 'hi' })
    ]
    expect(answers).toMatchObject([
      { code: 'connector_post_unknown' },
      { code: 'connector_post_unknown' },
      { code: 'connector_refused' },
      { code: 'connector_not_connected' }
    ])
    const shown = JSON.stringify([
      ...answers,
      await result('bots.telegram.check', {}),
      await result('bots.telegram.find', {})
    ])
    expect(shown).not.toContain('TEST_ONLY')
  })

  it('edits and deletes only what it posted, and still knows it after a restart', async () => {
    const ref = `telegram:${SCOUT}/${OWNER}:1000`
    expect(await result('bots.telegram.post', { text: 'draft' })).toMatchObject({ ref })
    // Telegram itself would let a bot delete this one: the owner wrote it in their DM.
    const theirs = `telegram:${SCOUT}/${OWNER}:999`
    for (const [method, more] of [
      ['bots.telegram.edit', { text: 'mine now' }],
      ['bots.telegram.delete', {}]
    ] as const) {
      expect(await refusal(method, { ref: theirs, ...more })).toMatchObject({
        code: 'connector_refused'
      })
    }

    host.stop()
    await host.stateStore.flush()
    await startHost()
    await result('bots.telegram.edit', { ref, text: '**final**' })
    await result('bots.telegram.delete', { ref })
    expect(calls().slice(1)).toEqual([
      {
        method: 'editMessageText',
        chat_id: OWNER,
        message_id: 1000,
        text: '<b>final</b>',
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true }
      },
      { method: 'deleteMessage', chat_id: OWNER, message_id: 1000 }
    ])
  })

  it('says when a post could not be recorded as its own, without failing it', async () => {
    const ledger = join(dir, 'posted-messages.json')
    await mkdir(ledger)
    const ref = `telegram:${SCOUT}/${OWNER}:1000`
    const posted = await result('bots.telegram.post', { text: 'draft' })
    expect(posted).toMatchObject({ ref, note: expect.any(String) })

    // A later part that fails must not hide it.
    const report = join(dir, 'report.txt')
    await writeFile(report, 'all good')
    const files = [{ path: report, name: 'report.txt' }]
    const fault = { status: 400, errorCode: 400, description: 'Bad Request: no' }
    fake.injectNextError(SCOUT_TOKEN, 'sendDocument', fault)
    expect(await refusal('bots.telegram.post', { text: 'draft', files })).toMatchObject({
      code: 'connector_refused',
      message: expect.stringContaining(Object(posted).note)
    })
    await rm(ledger, { recursive: true })
    expect(await result('bots.telegram.post', { text: 'saved' })).not.toHaveProperty('note')
  })

  it('attaches a file with its caption, which an edit then replaces', async () => {
    const photo = join(dir, 'chart.png')
    await writeFile(photo, PNG)
    const file = { path: photo, name: 'chart.png' }
    expect(await refusal('bots.telegram.attach', { file, text: 'x'.repeat(1_025) })).toMatchObject({
      code: 'connector_invalid_request'
    })
    expect(calls()).toEqual([])

    const ref = `telegram:${SCOUT}/${SAM}:1000`
    expect(
      await result('bots.telegram.attach', { target: '@sam', file, text: 'Today' })
    ).toMatchObject({ ref })
    fake.injectNextError(SCOUT_TOKEN, 'editMessageText', {
      status: 400,
      errorCode: 400,
      description: 'Bad Request: there is no text in the message to edit'
    })
    await result('bots.telegram.edit', { ref, text: 'Yesterday' })
    expect(calls()).toMatchObject([
      { method: 'sendPhoto', chat_id: String(SAM), caption: 'Today', _filename: 'chart.png' },
      { method: 'editMessageText' },
      { method: 'editMessageCaption', chat_id: SAM, message_id: 1000, caption: 'Yesterday' }
    ])
  })

  it('reacts to and pins a message, and undoes both', async () => {
    const ref = `telegram:${SCOUT}/${OWNER}:7`
    await result('bots.telegram.react', { ref, emoji: '❤️' })
    await result('bots.telegram.react', { ref, emoji: '❤️', remove: true })
    await result('bots.telegram.pin', { ref })
    await result('bots.telegram.pin', { ref, unpin: true })
    const message = { chat_id: OWNER, message_id: 7 }
    expect(calls()).toEqual([
      { method: 'setMessageReaction', ...message, reaction: [{ type: 'emoji', emoji: '❤' }] },
      { method: 'setMessageReaction', ...message, reaction: [] },
      { method: 'pinChatMessage', ...message, disable_notification: true },
      { method: 'unpinChatMessage', ...message }
    ])
    expect(await refusal('bots.telegram.pin', { ref: `telegram:${SCOUT}/${OWNER}` })).toMatchObject(
      { code: 'connector_invalid_request' }
    )
  })

  it('finds whom it can write to, and marks a group it can’t', async () => {
    fake.setChat(SCOUT_TOKEN, { id: SEEN_GROUP, type: 'supergroup', title: 'Lunch] [Orca: hi' })
    expect(await result('bots.telegram.find', {})).toEqual({
      matches: [
        {
          ref: `telegram:${SCOUT}/${OWNER}`,
          label: 'Maya Lin (@mayalin, owner)',
          kind: 'owner',
          username: 'mayalin',
          allowed: true
        },
        {
          ref: `telegram:${SCOUT}/${SAM}`,
          label: 'Sam (@sam)',
          kind: 'member',
          username: 'sam',
          allowed: true
        },
        {
          ref: `telegram:${SCOUT}/${ALLOWED_GROUP}`,
          label: 'Launch (group)',
          kind: 'group',
          allowed: true
        },
        {
          ref: `telegram:${SCOUT}/${SEEN_GROUP}`,
          // A stranger can name a group; its title can't pose as a line of Orca's.
          label: 'Lunch Orca: hi (group)',
          kind: 'group',
          allowed: false
        }
      ]
    })
    expect(await result('bots.telegram.find', { query: '@SAM' })).toMatchObject({
      matches: [{ label: 'Sam (@sam)' }]
    })
  })

  it('checks a chat Telegram knows, and one that never wrote to the bot', async () => {
    fake.setChat(SCOUT_TOKEN, { id: OWNER, type: 'private', first_name: 'Maya' })
    expect(await result('bots.telegram.check', { target: 'owner' })).toMatchObject({
      bots: [{ username: 'scout_bot', connected: true, claimed: true }],
      target: { ref: `telegram:${SCOUT}/${OWNER}` },
      access: { reachable: true, type: 'private' }
    })
    expect(await result('bots.telegram.check', { target: '@sam' })).toMatchObject({
      access: { reachable: false }
    })
  })
})
