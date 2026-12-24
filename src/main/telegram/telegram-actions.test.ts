// Integration tests for `orca telegram` through real connector.act, TelegramHostService, and FakeTelegramServer.
import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '../../shared/agent-session/agent-session-attachments'
import { BotSchema, type Bot, type BotMember } from '../../shared/bot-types'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { registerLocalChatActions } from '../local-connectors/chat-actions'
import { AgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { CONNECTOR_ACT_METHOD } from '../runtime/rpc/methods/connector-act'
import { createOrchestrationRpcHarness } from '../runtime/rpc/methods/orchestration/rpc-test-harness'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import {
  formatTelegramChatRef,
  formatTelegramMessageRef,
  formatTelegramWorkspaceRef,
  parseTelegramRef,
  type ParsedTelegramRef
} from './telegram-action-refs'
import { telegramChatActions } from './telegram-actions'
import { TelegramCredentialStore } from './telegram-credential-store'
import { TelegramHostService } from './telegram-host-service'
import { TelegramStateStore } from './telegram-state-store'

const SCOUT = '777001'
const SCOUT_TOKEN = `${SCOUT}:TEST_ONLY_scout_${'a'.repeat(20)}`
const RELAY = '888002'
const RELAY_TOKEN = `${RELAY}:TEST_ONLY_relay_${'b'.repeat(20)}`

const OWNER = 5001
const SAM = 6001
const UNSEEN_MEMBER = 6002
const GROUP = -1009001
const UNSEEN_GROUP = -1009002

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

describe('telegram action refs', () => {
  const cases: readonly (readonly [string, ParsedTelegramRef])[] = [
    ['telegram:777001:workspace', { kind: 'workspace', telegramBotId: '777001' }],
    ['telegram:777001:5001', { kind: 'chat', telegramBotId: '777001', chatId: 5001 }],
    ['telegram:777001:-1009001', { kind: 'chat', telegramBotId: '777001', chatId: -1009001 }],
    [
      'telegram:777001:5001:42',
      { kind: 'message', telegramBotId: '777001', chatId: 5001, messageId: 42 }
    ],
    [
      'telegram:777001:-1009001:7:42',
      { kind: 'message', telegramBotId: '777001', chatId: -1009001, threadId: 7, messageId: 42 }
    ]
  ]
  it.each(cases)('round-trips %s', (text, expected) => {
    const parsed = parseTelegramRef(text)
    expect(parsed).toEqual(expected)
    const formatted =
      expected.kind === 'workspace'
        ? formatTelegramWorkspaceRef(expected.telegramBotId)
        : expected.kind === 'chat'
          ? formatTelegramChatRef(expected.telegramBotId, expected.chatId)
          : formatTelegramMessageRef(
              expected.telegramBotId,
              expected.chatId,
              expected.messageId,
              expected.threadId
            )
    expect(formatted).toBe(text)
  })

  it('rejects invalid and unsupported ref spellings', () => {
    for (const bad of [
      'telegram:',
      'telegram:05001:5001',
      'telegram:777001:0',
      'telegram:777001:5001:dm',
      'telegram:777001:5001::42',
      'telegram:777001:-1009001:topic:7',
      'telegram:777001:-1009001:topic:7:42',
      'telegram:777001:-1009001:chain:42',
      'telegram:777001:9999999999999999',
      'lark:cli_1:oc_1'
    ]) {
      expect(parseTelegramRef(bad)).toBeNull()
    }
  })
})

describe('orca telegram actions via connector.act', () => {
  const harness = createOrchestrationRpcHarness()
  let dir: string
  let fake: FakeTelegramServer
  let credentials: TelegramCredentialStore
  let host: TelegramHostService
  let dispatcher: RpcDispatcher
  let runtime: ReturnType<typeof harness.setup>['runtime']
  let bot: Bot
  let unregisterActions: () => void
  let wakingTarget: { key: { source: 'telegram'; externalId: string }; place?: string } | null

  beforeEach(async () => {
    wakingTarget = null
    unregisterActions = registerLocalChatActions(telegramChatActions)
    dir = await mkdtemp(join(tmpdir(), 'orca-tg-actions-'))
    fake = new FakeTelegramServer()
    fake.registerBot(SCOUT_TOKEN, { id: Number(SCOUT), is_bot: true, first_name: 'Scout' })
    fake.registerBot(RELAY_TOKEN, { id: Number(RELAY), is_bot: true, first_name: 'Relay' })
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
        member(String(UNSEEN_MEMBER), 'Alex'),
        member(String(GROUP), 'Launch', { kind: 'group' }),
        member(String(UNSEEN_GROUP), 'Quiet Group', { kind: 'group' }),
        member('6003', 'Other link', { workspaceId: RELAY }),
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
    vi.spyOn(runtime, 'getExternalConversationSeam').mockImplementation(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only replyTarget is read.
      () => ({ replyTarget: () => wakingTarget }) as never
    )

    host = new TelegramHostService({
      userDataPath: dir,
      getBots: () => [bot],
      seam: () => null,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no inbound turn runs here.
      host: () => ({}) as never,
      replyJournal: () => null,
      credentialStore: credentials,
      stateStore: new TelegramStateStore(join(dir, 'state.json')),
      isEnabled: () => true,
      apiBaseUrl: fake.baseUrl,
      now: () => 1_700_000_000_000
    })
    await host.start()
    runtime.telegramHost = host

    await host.stateStore.recordPerson(SCOUT, {
      userId: String(SAM),
      name: 'Sam',
      username: 'Sam',
      seenInDm: true
    })
    await host.stateStore.recordPerson(SCOUT, {
      userId: String(UNSEEN_MEMBER),
      name: 'Alex',
      username: 'alex',
      seenInDm: false
    })
    await host.stateStore.recordPerson(SCOUT, {
      userId: '9009',
      name: 'Stranger',
      username: 'stranger',
      seenInDm: true
    })
    await host.stateStore.recordGroupChat(SCOUT, GROUP)

    const chat = (sessionId: string, workspaceId: string) => ({
      sessionId,
      location: { executionHostId: 'local', workspaceId },
      lease: { unreconciled: false, handoffStage: null, claimStatus: 'live', ownerProcess: {} }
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
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: botOfSession reads only getConversation.
    setStructuredAgentSessionHost({ deps: { store } } as never)
    dispatcher = new RpcDispatcher({ runtime, methods: [CONNECTOR_ACT_METHOD] })
  })

  afterEach(async () => {
    unregisterActions()
    setAgentSessionAttachmentStore(null)
    setStructuredAgentSessionHost(null)
    host.stop()
    await host.stateStore.flush()
    await fake.close()
    harness.cleanup()
    vi.restoreAllMocks()
    await rm(dir, { recursive: true, force: true })
  })

  const act = (
    verb: 'find' | 'post' | 'read',
    ref: string | undefined,
    args: Record<string, unknown> = {},
    sessionId = BOT_CHAT
  ) =>
    dispatcher.dispatch({
      id: 'r1',
      authToken: 'test',
      method: 'connector.act',
      params: { sessionId, source: 'telegram', verb, ...(ref !== undefined ? { ref } : {}), args }
    })

  const sendCalls = () =>
    fake.recordedCalls
      .filter(({ method }) => method === 'sendMessage')
      .map(({ token, body }) => ({ token, ...body }))

  it('lists only reachable owner and seen Who can ask people and groups', async () => {
    const res = await act('find', undefined)
    expect(res).toMatchObject({
      ok: true,
      result: {
        ok: true,
        result: {
          matches: [
            { ref: `telegram:${SCOUT}:${OWNER}`, label: 'Maya Lin (@mayalin, owner)' },
            { ref: `telegram:${SCOUT}:${SAM}`, label: 'Sam (@Sam)' },
            { ref: `telegram:${SCOUT}:${GROUP}`, label: 'Launch (Telegram group)' }
          ]
        }
      }
    })
    const personOnly = await act('find', '@sam')
    expect(personOnly).toMatchObject({
      ok: true,
      result: { ok: true, result: { matches: [{ ref: `telegram:${SCOUT}:${SAM}` }] } }
    })
  })

  it('posts to owner, allowed people, groups, replies under a posted ref, and posts in topics', async () => {
    const first = await act('post', 'owner', { text: 'Build **finished**.' })
    expect(first).toMatchObject({
      ok: true,
      result: {
        ok: true,
        result: {
          target: { ref: `telegram:${SCOUT}:${OWNER}:1000`, label: 'Maya Lin (@mayalin, owner)' }
        }
      }
    })
    const reply = await act('post', `telegram:${SCOUT}:${OWNER}:1000`, { text: 'Deployed too.' })
    expect(reply).toMatchObject({
      ok: true,
      result: { ok: true, result: { target: { ref: `telegram:${SCOUT}:${OWNER}:1001` } } }
    })
    const samPost = await act('post', '@Sam', { text: 'Ready for review.' })
    expect(samPost).toMatchObject({
      ok: true,
      result: { ok: true, result: { target: { ref: `telegram:${SCOUT}:${SAM}:1002` } } }
    })
    const topicPost = await act('post', `telegram:${SCOUT}:${GROUP}:12:42`, {
      text: 'In topic.'
    })
    expect(topicPost).toMatchObject({
      ok: true,
      result: { ok: true, result: { target: { ref: `telegram:${SCOUT}:${GROUP}:12:1003` } } }
    })
    await host.stateStore.bindThread(SCOUT, {
      conversationId: `telegram:${SCOUT}:${GROUP}:chain:50`,
      botId: bot.id,
      chatId: GROUP,
      kind: 'chain',
      rootMessageId: 50,
      messageIds: [50],
      updatedAt: 1
    })
    const chainPost = await act('post', `telegram:${SCOUT}:${GROUP}:50`, { text: 'In chain.' })
    expect(chainPost).toMatchObject({
      ok: true,
      result: { ok: true, result: { target: { ref: `telegram:${SCOUT}:${GROUP}:1004` } } }
    })
    expect(host.stateStore.findThreadByReply(SCOUT, GROUP, 1004)?.conversationId).toBe(
      `telegram:${SCOUT}:${GROUP}:chain:50`
    )
    expect(sendCalls()).toEqual([
      {
        token: SCOUT_TOKEN,
        chat_id: OWNER,
        text: 'Build <b>finished</b>.',
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true }
      },
      {
        token: SCOUT_TOKEN,
        chat_id: OWNER,
        text: 'Deployed too.',
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        reply_parameters: { message_id: 1000 }
      },
      {
        token: SCOUT_TOKEN,
        chat_id: SAM,
        text: 'Ready for review.',
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true }
      },
      {
        token: SCOUT_TOKEN,
        chat_id: GROUP,
        text: 'In topic.',
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        message_thread_id: 12,
        reply_parameters: { message_id: 42 }
      },
      {
        token: SCOUT_TOKEN,
        chat_id: GROUP,
        text: 'In chain.',
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        reply_parameters: { message_id: 50 }
      }
    ])
  })

  it('resolves numeric targets by chat id even when a group shares the same name', async () => {
    bot = { ...bot, members: [...bot.members, member('-1009003', String(SAM), { kind: 'group' })] }
    await host.stateStore.recordGroupChat(SCOUT, -1009003)
    const res = await act('post', String(SAM), { text: 'Direct by id.' })
    expect(res).toMatchObject({
      ok: true,
      result: { ok: true, result: { target: { ref: `telegram:${SCOUT}:${SAM}:1000` } } }
    })
    expect(sendCalls()).toEqual([
      {
        token: SCOUT_TOKEN,
        chat_id: SAM,
        text: 'Direct by id.',
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true }
      }
    ])
  })

  it('refuses unallowed recipients, unseen members/groups, and unclaimed or cross-bot links', async () => {
    for (const target of ['@stranger', '9009', '6003', '6004', `telegram:${SCOUT}:9009`]) {
      expect(await act('post', target, { text: 'hi' })).toMatchObject({
        ok: true,
        result: { ok: false, refusal: 'refused', message: expect.stringContaining('Who can ask') }
      })
    }
    expect(await act('post', 'Alex', { text: 'hi' })).toMatchObject({
      ok: true,
      result: {
        ok: false,
        refusal: 'refused',
        message: expect.stringContaining('must message this bot in Telegram first')
      }
    })
    expect(await act('post', `telegram:${SCOUT}:${UNSEEN_GROUP}`, { text: 'hi' })).toMatchObject({
      ok: true,
      result: {
        ok: false,
        refusal: 'refused',
        message: expect.stringContaining("isn't reachable yet")
      }
    })
    expect(sendCalls()).toEqual([])

    await host.updateBotMetadata(SCOUT, { ownerUserId: undefined })
    expect(await act('post', 'owner', { text: 'hi' })).toMatchObject({
      ok: true,
      result: { ok: false, refusal: 'not_connected' }
    })
    expect(sendCalls()).toEqual([])
  })

  it('enforces waking-conversation guard, look-around reads, and non-bot session checks', async () => {
    wakingTarget = { key: { source: 'telegram', externalId: `telegram:${SCOUT}:${OWNER}:dm` } }
    expect(await act('post', 'owner', { text: 'dup' })).toMatchObject({
      ok: true,
      result: { ok: false, refusal: 'use_reply' }
    })
    // Posting to a different allowed person is still permitted.
    expect(await act('post', '@sam', { text: 'heads up' })).toMatchObject({
      ok: true,
      result: { ok: true }
    })

    vi.spyOn(runtime.lookAround, 'botOfLook').mockReturnValue('bot-scout')
    expect(await act('find', undefined)).toMatchObject({ ok: true, result: { ok: true } })
    expect(await act('post', '@sam', { text: 'nope' })).toMatchObject({
      ok: false,
      error: { code: 'look_around_reads_only' }
    })

    expect(await act('find', undefined, {}, PROJECT_CHAT)).toMatchObject({
      ok: false,
      error: { code: 'not_a_bot_session' }
    })
  })

  it('maps Telegram API errors cleanly without leaking bot tokens', async () => {
    fake.injectNextError(SCOUT_TOKEN, 'sendMessage', {
      status: 403,
      errorCode: 403,
      description: `Forbidden: bot can't initiate conversation with a user bot${SCOUT_TOKEN}`
    })
    fake.injectNextError(SCOUT_TOKEN, 'sendMessage', {
      status: 500,
      errorCode: 500,
      description: `boom ${SCOUT_TOKEN}`,
      drop: true
    })
    fake.injectNextError(SCOUT_TOKEN, 'sendMessage', {
      status: 429,
      errorCode: 429,
      description: 'Too Many Requests',
      retryAfterSec: 12
    })
    const answers = [
      await act('post', '@sam', { text: 'hi' }),
      await act('post', '@sam', { text: 'hi' }),
      await act('post', '@sam', { text: 'hi' })
    ]
    expect(answers).toMatchObject([
      {
        ok: true,
        result: {
          ok: false,
          refusal: 'refused',
          message: expect.stringContaining('must message this bot in Telegram first')
        }
      },
      { ok: true, result: { ok: false, refusal: 'post_uncertain' } },
      { ok: true, result: { ok: false, refusal: 'rate_limited' } }
    ])
    expect(JSON.stringify(answers)).not.toContain('TEST_ONLY')
  })

  it('reports places, live capabilities, and refuses unsupported verbs', async () => {
    expect(await telegramChatActions.places(bot, runtime)).toEqual([
      { source: 'telegram', ref: `telegram:${SCOUT}:workspace`, label: '@scout_bot' }
    ])
    expect(await telegramChatActions.capabilities(bot, runtime)).toMatchObject({
      source: 'telegram',
      tool: 'orca telegram',
      available: true,
      verbs: ['find', 'read', 'post']
    })
    expect(await act('read', `telegram:${SCOUT}:${OWNER}`)).toMatchObject({
      ok: true,
      result: { ok: false, refusal: 'unsupported' }
    })
  })

  // The two dropped polls wait out the real 1 s and 2 s retry pauses.
  it('is not connected only when Telegram refuses the token, and says when it can only send', async () => {
    const link = () => telegramChatActions.capabilities(bot, runtime)
    const until = (state: string) =>
      vi.waitFor(() => expect(host.listBotStatuses()[0]?.pollState).toBe(state), { timeout: 8_000 })
    const failPolls = (status: number, times = 1) => {
      for (let i = 0; i < times; i += 1) {
        const fault = { status, errorCode: status, description: 'fault', drop: status === 0 }
        fake.injectNextError(SCOUT_TOKEN, 'getUpdates', fault)
      }
      fake.pushUpdate(SCOUT_TOKEN, {})
    }
    await until('connected')
    const healthy = await link()
    expect(healthy).toMatchObject({ available: true })
    failPolls(0, 2)
    await until('reconnecting')
    expect(await link()).toEqual(healthy)
    await until('connected')

    failPolls(409)
    await until('conflict')
    expect(await link()).toEqual({
      ...healthy,
      restrictions: [
        ...(healthy?.restrictions ?? []),
        '@scout_bot can send but not receive: another app, computer or webhook gets its messages. Ask your owner to stop it, then click Retry under Connectors → Telegram.'
      ]
    })
    expect(await act('post', 'owner', { text: 'Still here.' })).toMatchObject({
      result: { ok: true }
    })
    host.retryPoller(SCOUT)
    await until('connected')
    expect(await link()).toEqual(healthy)

    const refused =
      'Telegram rejected the token for @scout_bot. Ask your owner to reconnect it under Connectors → Telegram.'
    failPolls(401)
    await until('auth_error')
    expect(await link()).toMatchObject({ available: false, unavailableReason: refused })

    // A second link that works keeps the row connected, and the refused one is named.
    bot.telegramBots = [
      ...(bot.telegramBots ?? []),
      { telegramBotId: RELAY, botUsername: 'relay_bot' }
    ]
    await host.attachBot({
      ...host.getCredential(SCOUT)!,
      telegramBotId: RELAY,
      botToken: RELAY_TOKEN,
      botUsername: 'relay_bot'
    })
    const both = await link()
    expect(both).toMatchObject({ available: true })
    expect(both?.restrictions).toContain(refused)
  }, 20_000)

  it('shows earlier media placeholders, downloads admitted files, refuses unauthorized/evicted/oversized, and never leaks tokens', async () => {
    setAgentSessionAttachmentStore(
      new AgentSessionAttachmentStore(join(dir, AGENT_SESSION_ATTACHMENTS_DIR_NAME), {
        hasSession: () => true
      })
    )
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
    const longFileId = `AgACAgIAAx0C_${'A'.repeat(78)}`
    fake.addDownloadableFile(SCOUT_TOKEN, longFileId, 'photos/p100.png', png)
    const cred = host.getCredential(SCOUT)!
    const nowSec = 1_700_000_000
    const chat = { id: -500700, type: 'group' as const, title: 'Ops' }
    const route = (id: number, fromId: number, name: string, extra: Record<string, unknown>) =>
      host.router.routeUpdate(cred, {
        update_id: id,
        message: {
          message_id: id,
          chat,
          from: { id: fromId, is_bot: false, first_name: name },
          date: nowSec + id,
          ...extra
        }
      })
    await route(100, OWNER, 'Maya', {
      photo: [{ file_id: longFileId, file_unique_id: 'AQAD_100', width: 10, height: 10 }]
    })
    await route(101, 9009, 'Nora', {
      photo: [{ file_id: 'outsider_fid', file_unique_id: 'AQAD_101', width: 10, height: 10 }]
    })
    await route(102, SAM, 'Sam', {
      caption: 'C'.repeat(2_200),
      document: {
        file_id: 'big_fid',
        file_unique_id: 'AgAD_102',
        file_name: 'big.zip',
        file_size: 25 * 1024 * 1024
      }
    })
    const ask = await route(103, OWNER, 'Maya', { text: '@scout_bot check these' })
    const ref100 = `telegram:${SCOUT}:${chat.id}:100`
    const ref102 = `telegram:${SCOUT}:${chat.id}:102`
    expect(fake.recordedCalls.filter((c) => c.method === 'getFile')).toEqual([])
    expect(
      ask.kind === 'message' ? ask.context.map((c) => ('text' in c ? c.text : '')) : []
    ).toEqual([
      `[image AQAD_100: photo-100.jpg, image/jpeg; \`orca telegram read ${ref100} --download AQAD_100\` saves it]`,
      '[image: photo-101.jpg, image/jpeg]',
      `${'C'.repeat(1_999)}…\n\n[file: big.zip, application/octet-stream; over the 20 MB download limit]`
    ])
    const dl = await act('read', ref100, { download: 'AQAD_100', stream: true })
    expect(dl).toMatchObject({
      ok: true,
      result: { ok: true, result: { download: { id: 'AQAD_100', name: 'photo-100.png' } } }
    })
    const pathMatch = /"filePath":"([^"]+)"/.exec(JSON.stringify(dl))?.[1] ?? ''
    expect(Buffer.from(readFileSync(pathMatch)).equals(png)).toBe(true)
    expect(
      await act('read', `telegram:${SCOUT}:${chat.id}:101`, { download: 'AQAD_101' })
    ).toMatchObject({ ok: true, result: { ok: false, refusal: 'not_allowed' } })
    expect(await act('read', ref102, { download: 'AgAD_102' })).toMatchObject({
      ok: true,
      result: { ok: false, refusal: 'too_large' }
    })
    fake.injectNextError(SCOUT_TOKEN, 'getFile', {
      status: 500,
      errorCode: 500,
      description: `boom bot${SCOUT_TOKEN}`
    })
    const failed = await act('read', ref100, { download: 'AQAD_100' })
    expect(failed).toMatchObject({ ok: true, result: { ok: false, refusal: 'failed' } })
    expect(JSON.stringify(failed)).not.toContain('TEST_ONLY')
    host.recentContext.migrateChat(SCOUT, chat.id, -100500700)
    expect(
      host.recentContext.readContextItems(SCOUT, -100500700, undefined, 103, bot, String(OWNER))[0]
    ).toMatchObject({ text: '[image: photo-100.jpg, image/jpeg]' })
    expect(
      await act('read', `telegram:${SCOUT}:-100500700:100`, { download: 'AQAD_100' })
    ).toMatchObject({
      ok: true,
      result: { ok: false, refusal: 'not_found', message: expect.stringContaining('send it again') }
    })
  })
})
