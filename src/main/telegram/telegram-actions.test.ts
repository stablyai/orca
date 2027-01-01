// Integration tests for `orca telegram` through real connector.act, TelegramHostService, and FakeTelegramServer.
import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '#shared/agent-session/agent-session-attachments'
import { withPatchPlaceRefs } from '../automations/bot-automation-place-refs'
import { postToLocalResultPlace, resultPlaceLookup } from '../bots/runs/bot-result-place'
import { ConnectorRefNotFoundError } from '../connector-cloud/connector-ref-resolution'
import { BotSchema, type Bot, type BotMember } from '#shared/bot-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { registerLocalChatActions } from '../local-connectors/chat-actions'
import { AgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store'
import { setAgentSessionAttachmentStore } from '../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import type { AutomationBotTarget } from '#shared/automations/automation-definition'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { CONNECTOR_ACT_METHOD } from '../runtime/rpc/methods/connectors/connector-act'
import { THREAD_REPLIES_UNSUPPORTED } from '#shared/automation-event-triggers'
import { assertThreadReplies } from '../runtime/integrations/automations/runtime-automation-target'
import { patchBotAutomationUpdate } from '../runtime/integrations/automations/runtime-automation-bot-update'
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
const noCloud = () => null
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
    vi.spyOn(runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue()
    vi.spyOn(runtime.parts.bots.records, 'enabled').mockReturnValue(true)
    vi.spyOn(runtime.parts.bots.records, 'list').mockImplementation(() => [bot])
    vi.spyOn(runtime.parts.bots, 'getExternalConversationSeam').mockImplementation(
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
    runtime.parts.bots.telegramHost = host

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
        message: expect.stringContaining('has seen a message in')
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

  it('finds Turkish dotted-I names in Telegram destinations', async () => {
    await host.stateStore.recordPerson(SCOUT, {
      userId: '6010',
      name: 'İPEK',
      seenInDm: true
    })
    bot.members = [...bot.members, member('6010', 'İPEK')]
    expect(await act('find', 'ipek')).toMatchObject({
      ok: true,
      result: { result: { matches: [{ label: 'İPEK' }] } }
    })
  })

  it('posts to a group it has seen without letting anyone there ask, and says when it was removed', async () => {
    bot.members = bot.members.filter((each) => each.kind !== 'group')
    const ref = `telegram:${SCOUT}:${GROUP}`
    const left = {
      ok: true,
      result: { ok: false, message: expect.stringContaining('no longer in') }
    }

    // Telegram still names a group that removed the bot, or knows none.
    expect(await act('post', ref, { text: 'hi' })).toMatchObject(left)
    fake.setGroup(SCOUT_TOKEN, GROUP, 'Launch', [OWNER])
    expect(await act('post', ref, { text: 'hi' })).toMatchObject(left)
    expect(await act('find', 'launch')).toMatchObject({ result: { result: { matches: [] } } })
    expect(sendCalls()).toEqual([])

    fake.setGroup(SCOUT_TOKEN, GROUP, 'Launch', [OWNER, Number(SCOUT)])
    expect(await act('find', 'launch')).toMatchObject({
      ok: true,
      result: { result: { matches: [{ ref, label: 'Launch (Telegram group)' }] } }
    })
    // By its ref only: anyone can call a group like another one, or like a person.
    expect(await act('post', 'Launch', { text: 'Build is green' })).toMatchObject({
      result: { refusal: 'refused', message: expect.stringContaining('pass its ref') }
    })
    expect(await act('post', ref, { text: 'Build is green' })).toMatchObject({
      ok: true,
      result: { ok: true }
    })
    expect(sendCalls()).toMatchObject([{ chat_id: GROUP, text: 'Build is green' }])

    const asked = await host.router.routeUpdate(host.getCredential(SCOUT)!, {
      update_id: 70,
      message: {
        message_id: 70,
        chat: { id: GROUP, type: 'supergroup', title: 'Launch' },
        from: { id: 9009, is_bot: false, first_name: 'Nora' },
        date: 1_700_000_000,
        text: '@scout_bot hi'
      }
    })
    expect(asked.kind).toBe('notice')
  })

  it('keeps replies to a bot post inside the original chain in a forum topic', async () => {
    fake.setGroup(SCOUT_TOKEN, GROUP, 'Launch', [OWNER, Number(SCOUT)])
    await host.stateStore.bindThread(SCOUT, {
      conversationId: 'telegram:777001:-1009001:chain:42:7',
      botId: bot.id,
      chatId: GROUP,
      kind: 'chain',
      threadId: 7,
      rootMessageId: 42,
      messageIds: [42],
      updatedAt: 1_700_000_000_000
    })
    expect(await act('post', 'telegram:777001:-1009001:7:42', { text: 'Ready' })).toMatchObject({
      result: { ok: true, result: { target: { ref: 'telegram:777001:-1009001:7:1000' } } }
    })
    const chat = { id: GROUP, type: 'supergroup' as const, is_forum: true }
    const reply = await host.router.routeUpdate(host.getCredential(SCOUT)!, {
      update_id: 1001,
      message: {
        message_id: 1001,
        chat,
        date: 1_700_000_000,
        message_thread_id: 7,
        is_topic_message: true,
        from: { id: OWNER, is_bot: false, first_name: 'Maya' },
        reply_to_message: {
          message_id: 1000,
          chat,
          date: 1_700_000_000,
          from: { id: Number(SCOUT), is_bot: true, first_name: 'Scout' }
        },
        text: 'Go'
      }
    })
    expect(reply).toMatchObject({
      kind: 'message',
      externalId: 'telegram:777001:-1009001:chain:42:7',
      isNewThread: false
    })
  })

  it('posts to a group only after a clear yes that the bot and its owner are both in it', async () => {
    bot.members = bot.members.filter((each) => each.kind !== 'group')
    const ref = `telegram:${SCOUT}:${GROUP}`
    const both = [OWNER, Number(SCOUT)]
    const say = async (target: string) => JSON.stringify(await act('post', target, { text: 'hi' }))
    const fault = (method: string, status: number) =>
      fake.injectNextError(SCOUT_TOKEN, method, { status, errorCode: status, description: 'x' })

    // Anyone can add the bot to a group of their own.
    fake.setGroup(SCOUT_TOKEN, GROUP, 'Launch', [9009, Number(SCOUT)])
    expect(await act('find', 'launch')).toMatchObject({ result: { result: { matches: [] } } })
    expect(await say(ref)).toContain('groups its owner is in')
    // Unless the owner put it on Who can ask; the bot must still be in it.
    const others = bot.members
    bot.members = [...others, member(String(GROUP), 'Launch', { kind: 'group' })]
    expect(await say(ref)).toContain('"target"')
    fake.setGroup(SCOUT_TOKEN, GROUP, 'Launch', [9009])
    expect(await say(ref)).toContain('no longer in')
    bot.members = others

    fake.setGroup(SCOUT_TOKEN, GROUP, 'Launch', both)
    for (const method of ['getChat', 'getChatMember']) {
      fault(method, 500)
      expect(await say(ref)).toContain("Telegram didn't answer. Nothing sent.")
      fault(method, 401)
      expect(await say(ref)).toContain("Telegram rejected this bot's token")
    }
    expect(sendCalls()).toHaveLength(1)

    // One group without an answer is left out of the list, and holds up nobody else.
    await host.stateStore.recordGroupChat(SCOUT, UNSEEN_GROUP)
    fake.setGroup(SCOUT_TOKEN, UNSEEN_GROUP, 'Sam', both)
    fault('getChat', 429)
    const found = JSON.stringify(await act('find', undefined))
    expect(found).toContain('Some groups are left out: Telegram rate-limited')
    expect(found).not.toContain('Nothing sent')
    expect(found.match(/Telegram group\)/g)).toHaveLength(1)
    expect(await say('Sam')).toContain('"target"')
    // `find` checks 50 groups; a ref still reaches an older one.
    for (let id = 1; id <= 50; id += 1) {
      await host.stateStore.recordGroupChat(SCOUT, -id)
    }
    expect(JSON.stringify(await act('find', undefined))).not.toContain('Telegram group)')
    expect(await say(ref)).toContain('"target"')
    expect(sendCalls()).toMatchObject([{ chat_id: GROUP }, { chat_id: SAM }, { chat_id: GROUP }])

    // A longer name than the one listed is another one.
    const listedAs = 'Sam '.repeat(16).trim()
    bot.members = bot.members.map((each) =>
      each.id === String(SAM) ? { ...each, name: `${listedAs}!` } : each
    )
    expect(await say(`${listedAs}! Garden`)).toContain('"refused"')

    // A group the owner listed under a person's name: nobody gets a post meant for the other.
    for (const name of ['Sam', 'Sam [Ops]']) {
      const others = bot.members.filter((each) => each.kind !== 'group' && each.id !== String(SAM))
      bot.members = [...others, member(String(SAM), name)]
      bot.members.push(member(String(GROUP), name, { kind: 'group' }))
      for (const typed of [name, name.replace(/[[\]]/g, '')]) {
        const refusal = await say(typed)
        expect(refusal).toContain('"ambiguous"')
        expect(refusal).toContain(ref)
        expect(refusal).toContain(`telegram:${SCOUT}:${SAM}`)
      }
    }
    expect(sendCalls()).toHaveLength(3)
  })

  it('lets only someone who is in a group choose it for results', async () => {
    const ref = `telegram:${SCOUT}:${GROUP}`
    const asks = (userId: number) => [
      {
        kind: 'person' as const,
        source: 'telegram' as const,
        userId: String(userId),
        workspaceId: null,
        role: 'member' as const
      }
    ]
    const noSlack = async () => {
      throw new Error('looked in Slack')
    }
    const find = resultPlaceLookup(runtime, noCloud, noCloud)
    const place = { channel: ref, ref, label: 'Launch (Telegram group)' }
    fake.setGroup(SCOUT_TOKEN, GROUP, 'Launch', [OWNER, SAM, Number(SCOUT)])
    expect(await find(bot, undefined, 'launch', noSlack)).toEqual(place)
    expect(await find(bot, asks(SAM), ref, noSlack)).toEqual(place)

    const refusal = "Orca can't tell that whoever asks for this is in that place in Telegram"
    await expect(find(bot, asks(UNSEEN_MEMBER), ref, noSlack)).rejects.toThrow(refusal)
    await expect(find(bot, [{ kind: 'unknown' }], ref, noSlack)).rejects.toThrow(refusal)
    await expect(find(bot, [...asks(SAM), { kind: 'unknown' }], ref, noSlack)).rejects.toThrow(
      refusal
    )
    // An edit that keeps the saved words but names another place is checked too.
    const target = { botId: bot.id, runsIn: 'new' as const }
    const saved = { on: [], bot: { ...target, resultsTo: { channel: 'C0123ABCD' } } }
    const edit = { bot: { ...target, resultsTo: { channel: 'C0123ABCD', ref } } }
    await expect(
      withPatchPlaceRefs(null, bot.id, edit, saved, (...asked) =>
        find(bot, asks(UNSEEN_MEMBER), ...asked)
      )
    ).rejects.toThrow(refusal)
    // The bot and its owner answer first; then Telegram gives no answer about the person.
    const isMember = vi
      .spyOn(host.getClient(SCOUT)!, 'getChatMember')
      .mockImplementation(async (_chat, userId) => {
        if (userId === SAM) {
          throw new Error('no answer')
        }
        return { status: 'member', user: { id: userId, is_bot: false, first_name: 'x' } }
      })
    await expect(find(bot, asks(SAM), ref, noSlack)).rejects.toThrow(refusal)
    isMember.mockRestore()

    fake.setGroup(SCOUT_TOKEN, GROUP, 'Launch', [OWNER, SAM])
    await expect(find(bot, undefined, ref, noSlack)).rejects.toThrow('no longer in')
  })

  it('takes a group by name only once every other app has said it has no such place', async () => {
    fake.setGroup(SCOUT_TOKEN, GROUP, 'Launch', [OWNER, Number(SCOUT)])
    bot.slack = { appId: 'A1', teamId: 'T1' }
    const ref = `telegram:${SCOUT}:${GROUP}`
    const place = { channel: ref, ref, label: 'Launch (Telegram group)' }
    const lookup = resultPlaceLookup(runtime, noCloud, noCloud)
    const find = (written: string, inSlack: () => Promise<never>) =>
      lookup(bot, undefined, written, inSlack)
    const offline = async () => {
      throw new Error('Orca Cloud is not connected')
    }
    await expect(find('launch', offline)).rejects.toThrow(ref)
    expect(await find(ref, offline)).toEqual(place)
    const missing = async () => {
      throw new ConnectorRefNotFoundError('Nothing in Slack')
    }
    expect(await find('launch', missing)).toEqual(place)
    // An app without an answer is no "no" either.
    fake.injectNextError(SCOUT_TOKEN, 'getChat', { status: 500, errorCode: 500, description: 'x' })
    await expect(find('launch', missing)).rejects.toThrow("Telegram didn't answer")
  })

  it('says what Orca Cloud lacks for Discord, and asks Slack nothing for a bot that is not there', async () => {
    const ref = 'discord:7:8'
    const inDiscord: Bot = {
      ...bot,
      telegramBots: [],
      discordServers: [{ guildId: '7', guildName: 'Acme' }]
    }
    const find = (written: string, features: ReadonlySet<string> | null) =>
      resultPlaceLookup(
        runtime,
        () => async () => ({ ref, label: '#general' }),
        () => features
      )(inDiscord, undefined, written, async () => {
        throw new Error('looked in Slack')
      })
    const later = "can't go to a channel in Discord yet"
    for (const written of ['general', ref]) {
      await expect(find(written, new Set())).rejects.toThrow(later)
      await expect(find(written, null)).rejects.toThrow("once it's connected")
      expect(await find(written, new Set(['discord.post']))).toMatchObject({ ref })
    }
    const post = { postId: 'run-1', text: 'Report', sessionId: 's-1' }
    const place = { channel: ref, ref }
    const saved = (features: ReadonlySet<string> | null | undefined) =>
      postToLocalResultPlace(runtime, inDiscord, place, post, async () => features)
    expect((await saved(new Set()))?.error).toContain(later)
    expect(await saved(new Set(['discord.post']))).toBeNull()
    // Never sent to a cloud that has not said it takes it; signed out has words of its own.
    expect((await saved(null))?.error).toContain("isn't connected")
    expect(await saved(undefined)).toBeNull()
  })

  it('lets somebody who may only ask edit an automation only when they see the place it posts in', async () => {
    fake.setGroup(SCOUT_TOKEN, GROUP, 'Launch', [OWNER, SAM, Number(SCOUT)])
    const ref = `telegram:${SCOUT}:${GROUP}`
    const target = { botId: bot.id, runsIn: 'new' as const, resultsTo: { channel: ref, ref } }
    const lookups = {
      placeRefs: () => null,
      resultPlaces: resultPlaceLookup(runtime, noCloud, noCloud),
      webhooks: { hearing: () => ({}) },
      botHasOtherExternalReach: () => false
    }
    const edit = (userId: number, more = {}) => {
      const askers = [
        { kind: 'person', source: 'telegram', userId: String(userId), workspaceId: null }
      ]
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what an edit of the prompt reads.
      const asked = [
        lookups,
        { getBots: () => [bot], getSettings: () => ({}) },
        { id: 'auto-1', agentId: 'claude', bot: target },
        { prompt: 'Post the plans', askers, ...more },
        { prompt: 'Post the plans', ...more }
      ] as unknown as Parameters<typeof patchBotAutomationUpdate>
      return patchBotAutomationUpdate(...asked)
    }
    await expect(edit(SAM)).resolves.toBeUndefined()
    const relabelled = { bot: { ...target, resultsTo: { channel: ref, ref, label: 'Another' } } }
    for (const more of [{}, relabelled]) {
      await expect(edit(UNSEEN_MEMBER, more)).rejects.toThrow("Orca can't tell that whoever asks")
    }
    // The owner gives it to another bot, which must be in that group itself.
    const other = { ...bot, id: 'bot-relay', name: 'Relay' }
    const giveTo = (telegramBots: Bot['telegramBots']) => {
      const to = { ...other, telegramBots }
      const moved = { bot: { ...target, botId: other.id } }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what an edit of the bot reads.
      const asked = [
        lookups,
        { getBots: () => [bot, to], getSettings: () => ({}) },
        { id: 'auto-1', agentId: 'claude', bot: target },
        moved,
        { ...moved }
      ] as unknown as Parameters<typeof patchBotAutomationUpdate>
      return patchBotAutomationUpdate(...asked)
    }
    await expect(giveTo([])).rejects.toThrow("Relay isn't connected to Telegram")
    await expect(giveTo([{ telegramBotId: RELAY, botUsername: 'relay_bot' }])).rejects.toThrow(
      "in none of this bot's Telegram connections"
    )
  })

  it("ends a chosen thread's answers when results go to a group instead, and at no other edit", async () => {
    fake.setGroup(SCOUT_TOKEN, GROUP, 'Launch', [OWNER, Number(SCOUT)])
    const chat = { sessionId: 'chat-1', toConversation: true as const }
    const saved = { botId: bot.id, runsIn: 'chat' as const, resultsTo: 'chat' as const, chat }
    const relay = { ...bot, id: 'bot-relay', name: 'Relay' }
    const edited = async (resultsTo: unknown, from: AutomationBotTarget = saved, to = bot) => {
      const patch = { bot: { ...saved, botId: to.id, chat: { sessionId: 'chat-1' }, resultsTo } }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what an edit of the target reads.
      const asked = [
        {
          placeRefs: () => null,
          resultPlaces: resultPlaceLookup(runtime, noCloud, noCloud),
          webhooks: { hearing: () => ({}) },
          botChat: async () => null,
          botHasOtherExternalReach: () => false
        },
        { getBots: () => [bot, relay], getSettings: () => ({}) },
        { id: 'auto-1', agentId: 'claude', bot: from },
        patch,
        patch
      ] as unknown as Parameters<typeof patchBotAutomationUpdate>
      await patchBotAutomationUpdate(...asked)
      return patch.bot.chat
    }
    expect(await edited('chat')).toHaveProperty('toConversation', true)
    expect(await edited({ channel: 'launch' })).not.toHaveProperty('toConversation')
    expect(await edited('none')).not.toHaveProperty('toConversation')
    // The chat is the first bot's alone.
    await expect(edited('thread', saved, relay)).rejects.toThrow('Relay has no chat')
    // A wait goes on where it was made, whatever happens to its copy.
    const ref = `telegram:${SCOUT}:${GROUP}`
    const copy = { channel: ref, ref, label: 'Launch (Telegram group)' }
    const wait = { ...saved, chat: { ...chat, homeIfGone: true as const } }
    expect(await edited({ channel: 'launch' }, wait)).toEqual(wait.chat)
    for (const resultsTo of [{ ...copy }, { channel: 'launch' }, 'chat', 'none']) {
      expect(await edited(resultsTo, { ...wait, resultsTo: copy })).toEqual(wait.chat)
    }
    // A new conversation names no chat, so an older cloud must take thread answers for its events.
    const event = [{ id: 'e1', source: 'slack' as const, event: 'mentioned' as const }]
    const thread = { ...saved, resultsTo: 'thread' as const }
    const save = (runsIn: 'new' | 'chat') =>
      assertThreadReplies(() => false, { ...thread, runsIn }, event)
    expect(() => save('new')).toThrow(THREAD_REPLIES_UNSUPPORTED)
    expect(() => save('chat')).not.toThrow()
  })

  it('looks up a changed ref again, whatever it looks like', async () => {
    const target = { botId: bot.id, runsIn: 'new' as const }
    const saved = {
      on: [],
      bot: { ...target, resultsTo: { channel: 'C0123ABCD', ref: 'slack:T1:C0123ABCD' } }
    }
    const looked: string[] = []
    for (const ref of ['feishu:oc_private', 'C99999999', 'slack:T1:C99999999']) {
      const edit = { bot: { ...target, resultsTo: { channel: 'C0123ABCD', ref } } }
      await expect(
        withPatchPlaceRefs(null, bot.id, edit, saved, async (written) => {
          looked.push(written)
          throw new Error('not theirs')
        })
      ).rejects.toThrow('not theirs')
    }
    expect(looked).toEqual(['feishu:oc_private', 'C99999999', 'slack:T1:C99999999'])
  })

  it('leads an older ref of a group to its new id, and one of a message nowhere', async () => {
    const [now, old] = [-1009009, `telegram:${SCOUT}:${GROUP}`]
    fake.setGroup(SCOUT_TOKEN, now, 'Launch', [Number(SCOUT)])
    await host.stateStore.migrateChat(SCOUT, GROUP, now)
    for (const target of [old, String(GROUP), `telegram:${SCOUT}:${now}`]) {
      expect(await act('post', target, { text: 'hi' })).toMatchObject({ result: { ok: true } })
    }
    expect(sendCalls()).toMatchObject([{ chat_id: now }, { chat_id: now }, { chat_id: now }])
    const noSlack = async () => {
      throw new Error('looked in Slack')
    }
    // The owner isn't in it: only Who can ask, saved with the older id, allows it.
    expect(
      await resultPlaceLookup(runtime, noCloud, noCloud)(bot, undefined, old, noSlack)
    ).toMatchObject({
      label: 'Launch (Telegram group)'
    })
    // Message 77 of before is another one there.
    await host.router.routeUpdate(host.getCredential(SCOUT)!, {
      update_id: 77,
      message: {
        message_id: 77,
        chat: { id: now, type: 'supergroup', title: 'Launch' },
        from: { id: OWNER, is_bot: false, first_name: 'Maya' },
        date: 1_700_000_000,
        document: { file_id: 'other', file_unique_id: 'AgAD_77', file_name: 'other.txt' }
      }
    })
    for (const [verb, args] of [
      ['post', { text: 'hi' }],
      ['read', { download: 'AgAD_77' }]
    ] as const) {
      expect(await act(verb, `${old}:77`, args)).toMatchObject({
        result: { ok: false, refusal: 'not_found' }
      })
    }
    expect(sendCalls()).toHaveLength(3)
    expect(await act('find', 'launch')).toMatchObject({
      result: { result: { matches: [{ ref: `telegram:${SCOUT}:${now}` }] } }
    })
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

    vi.spyOn(runtime.parts.bots.lookAround, 'botOfLook').mockReturnValue('bot-scout')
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
