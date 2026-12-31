import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { refuse } from '#shared/agent-session/failures/agent-session-wire-refusals'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { FakeLarkServer } from '../lark/__tests__/fake-lark-server'
import { LarkCredentialStore } from '../lark/lark-credential-store'
import { LarkHostService } from '../lark/lark-host-service'
import { larkConversationExternalId } from '../lark/lark-message-text'
import { LarkRestClient } from '../lark/lark-rest-client'
import { LarkStateStore } from '../lark/lark-state-store'
import { findLink } from './external-conversation-links'
import { deliverLocalMessage } from './local-connector-admission'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { FakeTelegramServer } from '../telegram/__tests__/fake-telegram-server'
import { TelegramBotApiClient } from '../telegram/telegram-bot-api'
import { TelegramBridge } from '../telegram/telegram-bridge'
import { TelegramRecentContext } from '../telegram/telegram-recent-context'
import { TelegramRouter } from '../telegram/telegram-router'
import { sendTelegramChoices } from '../telegram/telegram-send-choices'
import { TelegramStateStore } from '../telegram/telegram-state-store'
import { chatPaneKey } from './external-conversation-chat'
import * as sessionLineage from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import * as disconnectReplies from '../local-connectors/disconnect-replies'
import type { ConversationEvent, ConversationSnapshot } from './external-conversation-event-types'
import { HOST_CLOCK } from './external-conversation-host'
import type { ExternalConversationSeam } from './external-conversation-seam'
import {
  HOME_CHAT_ID,
  LARK_APP_ID,
  scoutBot,
  createRealSeamHarness
} from './local-dm-own-chats.test-fixture'
// Loaded up front: the code under test imports it lazily, and a cold load outlasts the wait.
import '../telegram/telegram-host-service'

vi.mock('../imessage/imessage-switch', () => ({ requireIMessageHost: () => {} }))

const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')

describe('Local connectors: own DM chats, bot-chat migration, and worker reports', () => {
  let previousSecretStore: PropertyDescriptor | undefined
  const cleanups: (() => void | Promise<void>)[] = []

  beforeEach(() => {
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    const unused = (): never => {
      throw new Error('unused')
    }
    setSecretStore({
      isEncryptionAvailable: () => false,
      describeProtectionGap: () => null,
      encryptString: unused,
      decryptString: unused
    })
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    for (const cleanup of cleanups.splice(0).toReversed()) {
      await cleanup()
    }
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
  })

  it('Telegram: takes the first press of an allowed person on a reply’s buttons, after a restart too, and never a command', async () => {
    const bot = scoutBot([{ id: '600', name: 'Sam', source: 'telegram', workspaceId: '10' }])
    const h = createRealSeamHarness(bot, () => {})
    cleanups.push(() => h.close())
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a reply reads only connectorReplies().
    const chats = { deps: { store: { connectorReplies: () => h.replyJournal } } } as never
    setStructuredAgentSessionHost(chats)
    cleanups.push(() => setStructuredAgentSessionHost(null))
    const server = new FakeTelegramServer()
    await server.start()
    cleanups.push(() => server.close())
    const token = '10:TEST_ONLY_telegram_choice'
    server.registerBot(token, { id: 10, is_bot: true, first_name: 'Scout' })
    const client = new TelegramBotApiClient({ token, apiBaseUrl: server.baseUrl })
    const key = { source: 'telegram' as const, externalId: 'telegram:10:-100:topic:23' }
    const sessionId = testOrcaSessionId('00000002')
    h.runOrcaTypedTurn(sessionId, 'Start', 'Ready')
    h.seam.linkChat(key, {
      sessionId,
      agent: bot.agent,
      worktreeId: folderWorkspaceKey(bot.folderWorkspaceId),
      bot: { kind: 'bot', botId: bot.id }
    })
    const start = () => {
      const stateStore = new TelegramStateStore(join(h.dir, 'telegram.json'))
      const bridge = new TelegramBridge({
        stateStore,
        host: () => h.host,
        seam: () => h.seam,
        getClient: () => client,
        listConnectedBotIds: () => ['10'],
        getBotForTelegramId: () => bot,
        replyJournal: () => h.replyJournal
      })
      cleanups.push(() => bridge.stopWatching())
      return { bridge, stateStore }
    }
    const before = start()
    const telegramHost = {
      stateStore: before.stateStore,
      repliesFilled: () => void before.bridge.drainReplies(),
      getClient: () => client,
      getCredential: null,
      toStatus: null,
      recentContext: null
    }
    const reply = { paneKey: chatPaneKey(sessionId), replyId: 'ship', key, text: 'Ship it?' }
    const send = (getClient: () => TelegramBotApiClient | null) =>
      sendTelegramChoices(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the buttons read only the Telegram host.
        { parts: { bots: { telegramHost: { ...telegramHost, getClient } } } } as never,
        { ...reply, turnId: 1 },
        ['Yes', '!compact']
      )
    expect(await send(() => null)).toMatchObject({ refused: expect.stringContaining('connected') })
    expect(await send(() => client)).toEqual({})
    setStructuredAgentSessionHost(null)
    before.bridge.stopWatching()
    await before.stateStore.flush()
    const posts = server.recordedCalls.filter(({ method }) => method === 'sendMessage')
    expect(posts).toHaveLength(1)
    const [yes, compact] = JSON.stringify(posts[0]!.body.reply_markup).match(/c:[^"]+/g)!

    const { bridge, stateStore } = start()
    await stateStore.load()
    const recentContext = new TelegramRecentContext()
    const router = new TelegramRouter({ stateStore, recentContext, getBot: () => bot })
    let update = 0
    const press = async (id: number, data: string, on = {}) => {
      update += 1
      const chat = { id: -100, type: 'supergroup' as const }
      const routed = await router.routeUpdate(
        {
          telegramBotId: '10',
          botId: bot.id,
          botToken: token,
          botUsername: 'scout_bot',
          botName: 'Scout',
          ownerUserId: '500',
          updatedAt: '2026-01-01'
        },
        {
          update_id: update,
          callback_query: {
            id: String(update),
            data,
            from: { id, first_name: 'Sam', is_bot: false },
            message: {
              chat,
              message_id: 1000,
              date: 1,
              message_thread_id: 23,
              text: 'Ship it?',
              ...on
            }
          }
        }
      )
      if (routed.kind !== 'callback') {
        throw new Error(`Not a press: ${routed.kind}`)
      }
      await bridge.handleCallback(routed)
    }
    await press(700, yes!)
    // From another topic, on a deleted message, and a week later.
    await press(500, yes!, { message_thread_id: 24 })
    await press(500, yes!, { date: 0, text: undefined })
    const late = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 8 * 24 * 60 * 60 * 1000)
    await press(500, yes!)
    late.mockRestore()
    bot.paused = true
    await press(500, yes!)
    bot.paused = false
    expect(h.textsIn(sessionId).slice(1)).toEqual([])
    await Promise.all([press(600, compact!), press(500, yes!)])
    await press(500, yes!)
    const said = h.textsIn(sessionId).slice(1)
    expect(said).toHaveLength(1)
    expect(said[0]).toContain('!compact')
    expect(said[0]).toContain('which said:\nShip it?')
    const shown = server.recordedCalls.map(({ method, body }) => [method, body.text])
    const popups = shown.filter(([method]) => method === 'answerCallbackQuery')
    const expired = 'These choices have expired; write your answer in the chat instead.'
    expect(popups.map(([, text]) => text)).toEqual([
      expect.stringContaining('Only the bot’s owner'),
      expired,
      expired,
      expired,
      'Scout is paused. Turn it back on in Orca.',
      undefined,
      'Another answer is on its way to the bot.',
      'Already answered.'
    ])
    expect(shown.map(([method]) => method)).not.toContain('editMessageText')
    expect(shown.map(([method]) => method)).toContain('setMessageReaction')
  })

  const larkApp = {
    appId: LARK_APP_ID,
    appSecret: 'sec_dm_own_01',
    botOpenId: 'ou_bot_scout',
    botName: 'Scout'
  }
  it('Lark: migrates bot-chat DM, isolates two DM people, delivers DM & group worker reports across restart, and never posts Orca-typed turns', async () => {
    const bot = scoutBot([
      { id: 'ou_member_daniel', name: 'Daniel Cho', source: 'lark', workspaceId: LARK_APP_ID }
    ])
    let activeService: LarkHostService | null = null
    const h = createRealSeamHarness(bot, () => activeService?.repliesFilled())
    cleanups.push(() => h.close())

    const server = new FakeLarkServer()
    server.registerApp(larkApp)
    await server.start()
    cleanups.push(() => server.close())

    const ownerExtId = larkConversationExternalId(LARK_APP_ID, 'oc_dm_maya')
    const teammateExtId = larkConversationExternalId(LARK_APP_ID, 'oc_dm_daniel')
    h.seedLegacyBotChatLink('lark', ownerExtId)

    const credStore = new LarkCredentialStore(join(h.dir, 'lark-apps.enc'))
    const statePath = join(h.dir, 'lark-state.json')
    let stateStore = new LarkStateStore(statePath)
    vi.spyOn(disconnectReplies, 'localReplyJournal').mockReturnValue(h.replyJournal)
    await credStore.saveApp({
      ...larkApp,
      region: 'lark',
      botId: bot.id,
      ownerOpenId: 'ou_owner_maya'
    })
    cleanups.push(() => activeService?.stop())
    const startService = async (store: LarkStateStore) => {
      stateStore = store
      const svc = new LarkHostService({
        userDataPath: h.dir,
        getBots: () => [bot],
        seam: () => h.seam,
        host: () => h.host,
        replyJournal: () => h.replyJournal,
        credentialStore: credStore,
        stateStore: store,
        isEnabled: () => true,
        domainOverride: server.baseUrl,
        now: () => h.getNow(),
        outboxRetryBaseMs: 25
      })
      activeService = svc
      await svc.start()
      await server.waitForClient(LARK_APP_ID)
      return svc
    }
    const service = await startService(stateStore)

    const linkOf = (externalId: string) => findLink(h.store, { source: 'lark', externalId })?.link
    const pushDm = (openId: string, chatId: string, messageId: string, text: string) =>
      server.pushEvent(LARK_APP_ID, 'im.message.receive_v1', {
        sender: { sender_id: { open_id: openId }, sender_type: 'user' },
        message: {
          message_id: messageId,
          chat_id: chatId,
          chat_type: 'p2p',
          message_type: 'text',
          content: JSON.stringify({ text })
        }
      })
    const targetOf = (op: (typeof server.ops)[number]) =>
      op.targetId ??
      server.ops.find(
        (o) => o.kind !== 'patch' && o.kind !== 'delete' && o.messageId === op.messageId
      )?.targetId
    const countSent = (targetId: string, text: string) =>
      server.ops.filter((op) => targetOf(op) === targetId && op.content?.includes(text)).length

    // 1) Owner DM bound to legacy bot-chat + teammate DM at once -> each gets its own bot chat, not Home Chat.
    await Promise.all([
      pushDm('ou_owner_maya', 'oc_dm_maya', 'om_maya_1', 'start owner worker'),
      pushDm('ou_member_daniel', 'oc_dm_daniel', 'om_daniel_1', 'teammate question')
    ])

    await vi.waitFor(() => {
      expect(linkOf(ownerExtId)?.bot?.kind).toBe('bot')
      expect(linkOf(teammateExtId)?.bot?.kind).toBe('bot')
    })
    const ownerSession = linkOf(ownerExtId)!.sessionId
    const teammateSession = linkOf(teammateExtId)!.sessionId
    expect(new Set([HOME_CHAT_ID, ownerSession, teammateSession]).size).toBe(3)

    h.finishLatestInboundTurn(ownerSession, 'Owner initial reply')
    h.finishLatestInboundTurn(teammateSession, 'Teammate initial reply')
    await vi.waitFor(() => {
      expect(countSent('oc_dm_maya', 'Owner initial reply')).toBe(1)
      expect(countSent('oc_dm_daniel', 'Teammate initial reply')).toBe(1)
    })
    expect(countSent('oc_dm_maya', 'Teammate initial reply')).toBe(0)

    // 2) Worker report after DM turn ended reaches the DM once; Orca-typed turn does NOT post.
    h.runWorkerReportTurn(ownerSession, 'Worker finished DM check')
    await vi.waitFor(() => expect(countSent('oc_dm_maya', 'Worker finished DM check')).toBe(1))
    h.runOrcaTypedTurn(ownerSession, 'local note in Orca', 'Private Orca answer')
    await server.pushEvent(LARK_APP_ID, 'im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner_maya' }, sender_type: 'user' },
      message: {
        message_id: 'om_grp_root',
        chat_id: 'oc_grp_eng',
        chat_type: 'group',
        message_type: 'text',
        content: JSON.stringify({ text: '@_user_1 kick off group worker' }),
        mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot_scout' }, name: 'Scout' }]
      }
    })
    await vi.waitFor(() => expect(stateStore.listThreadsForApp(LARK_APP_ID)).toHaveLength(1))
    const groupExtId = larkConversationExternalId(
      LARK_APP_ID,
      stateStore.listThreadsForApp(LARK_APP_ID)[0]!.threadId
    )
    await vi.waitFor(() => expect(linkOf(groupExtId)).toBeDefined())
    const groupSession = linkOf(groupExtId)!.sessionId
    h.finishLatestInboundTurn(groupSession, 'Group worker started')
    await vi.waitFor(() => expect(countSent('om_grp_root', 'Group worker started')).toBe(1))
    h.runWorkerReportTurn(groupSession, 'Group worker report done')
    await vi.waitFor(() => expect(countSent('om_grp_root', 'Group worker report done')).toBe(1))
    expect(server.ops.some((op) => op.content?.includes('Private Orca answer'))).toBe(false)

    // `!new` while the chat works is answered at once and leaves no Working card behind.
    await pushDm('ou_owner_maya', 'oc_dm_maya', 'om_maya_2', 'a long task')
    await vi.waitFor(() => expect(stateStore.listPendingStatusCards(LARK_APP_ID)).toHaveLength(1))
    h.holds.set(ownerSession, 'turnActive')
    await pushDm('ou_owner_maya', 'oc_dm_maya', 'om_maya_3', '!new')
    await vi.waitFor(() => expect(countSent('oc_dm_maya', 'Run !new when')).toBe(1))
    h.holds.clear()
    h.finishLatestInboundTurn(ownerSession, 'Long task done')
    await vi.waitFor(() => expect(countSent('oc_dm_maya', 'Long task done')).toBe(1))
    await vi.waitFor(() => expect(stateStore.listPendingStatusCards(LARK_APP_ID)).toEqual([]))
    // Idle, it leaves one small grey line and no status card.
    const before = server.ops.length
    await pushDm('ou_member_daniel', 'oc_dm_daniel', 'om_daniel_2', '!new')
    await vi.waitFor(() => expect(countSent('oc_dm_daniel', 'Context cleared</font>')).toBe(1))
    expect(
      server.ops.slice(before).filter((op) => targetOf(op) === 'oc_dm_daniel' && op.content)
    ).toHaveLength(1)

    // `!compact` shows its Working card until Orca's line takes its place.
    await pushDm('ou_owner_maya', 'oc_dm_maya', 'om_maya_4', '!compact')
    await vi.waitFor(() => expect(stateStore.listPendingStatusCards(LARK_APP_ID)).toHaveLength(1))
    await vi.waitFor(() => expect(h.textsIn(ownerSession).at(-1)).toBe('/compact'))
    h.runLatest(ownerSession).end('success')
    await vi.waitFor(() => expect(countSent('oc_dm_maya', 'Context compacted')).toBe(1))
    // Its time is never counted from 1970.
    expect(JSON.stringify(server.ops)).not.toMatch(/\d{6}h \d+m/)
    await vi.waitFor(() => expect(stateStore.listPendingStatusCards(LARK_APP_ID)).toEqual([]))
    // One that failed never folds its card to Done.
    await pushDm('ou_owner_maya', 'oc_dm_maya', 'om_maya_5', '!compact')
    await vi.waitFor(() => expect(stateStore.listPendingStatusCards(LARK_APP_ID)).toHaveLength(1))
    const compacts = () => h.textsIn(ownerSession).filter((text) => text === '/compact')
    await vi.waitFor(() => expect(compacts()).toHaveLength(2))
    const failing = server.ops.length
    h.runLatest(ownerSession).end('failure', { failure: { kind: 'compactionFailed' } })
    await vi.waitFor(() => expect(countSent('oc_dm_maya', 'Compaction failed')).toBe(1))
    const folded = JSON.stringify(server.ops.slice(failing).filter(({ kind }) => kind === 'patch'))
    expect(folded).toContain('Failed')
    expect(folded).not.toContain('Done')

    // 3) Restart between report turn end and delivery: send fails -> stop -> reopen state & journal -> delivers once.
    const sendSpy = vi
      .spyOn(LarkRestClient.prototype, 'sendMessage')
      .mockRejectedValue(new Error('offline_before_restart'))
    h.runWorkerReportTurn(ownerSession, 'Report across Lark restart')
    await h.waitOwed(`lark:${LARK_APP_ID}`, 'Report across Lark restart')
    await vi.waitFor(() =>
      expect(
        sendSpy.mock.calls.some((a) => JSON.stringify(a[0]).includes('Report across Lark restart'))
      ).toBe(true)
    )
    expect(countSent('oc_dm_maya', 'Report across Lark restart')).toBe(0)
    service.stop()
    await stateStore.flush()
    sendSpy.mockRestore()
    h.reopenJournal()
    await startService(new LarkStateStore(statePath))
    await vi.waitFor(() => expect(countSent('oc_dm_maya', 'Report across Lark restart')).toBe(1))
  })

  describe('`!new`', () => {
    const DM = 'telegram:77:501:dm'
    const ownerSays = (text: string) => ({
      userId: '501',
      role: 'owner' as const,
      place: { kind: 'direct_message' as const, id: '501' },
      text,
      context: []
    })
    const setup = (bot = scoutBot()) => {
      const h = createRealSeamHarness(bot, () => {})
      cleanups.push(() => h.close())
      vi.spyOn(disconnectReplies, 'localReplyJournal').mockReturnValue(h.replyJournal)
      vi.spyOn(sessionLineage, 'readAgentSessionRecordStore').mockReturnValue(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what tells an empty chat.
        {
          getRecord: (id: string) =>
            h.textsIn(id).length > 0 ? null : { providerHandleChain: [] },
          listRecords: () => []
        } as unknown as ReturnType<typeof sessionLineage.readAgentSessionRecordStore>
      )
      const say = (
        id: string,
        text: string,
        {
          externalId = DM,
          images,
          seam = h.seam
        }: Partial<{
          externalId: string
          images: string[]
          seam: ExternalConversationSeam
        }> = {}
      ) =>
        deliverLocalMessage(seam, h.host, { source: 'telegram', externalId }, id, {
          agent: bot.agent,
          target: { kind: 'bot', botId: bot.id },
          prompt: text,
          asker: ownerSays(text),
          reply: { account: 'telegram:77' },
          ...(images ? { images } : {})
        })
      const linkOf = (externalId = DM) =>
        findLink(h.store, { source: 'telegram', externalId })!.link
      const said = async () =>
        (await h.replyJournal.readOwed('telegram:77', null, 50)).map((row) => row.fill?.prose)
      return { h, say, linkOf, said }
    }

    it('clears the chat it is sent in as `/clear` does, once, and results still reach it', async () => {
      const { h, say, linkOf, said } = setup()
      h.seam.watch({ ...h.host, localBridge: true }, () => {})
      await say('m1', 'my code word is walnut')
      await say('t1', 'teammate asks', { externalId: 'telegram:77:502:dm' })
      const chat = linkOf().sessionId
      h.finishLatestInboundTurn(chat, 'Noted')
      const heard = h.textsIn(chat)
      const done = { outcome: 'accepted', answered: true, cleared: true }
      expect(await Promise.all([say('m2', ' !NEW '), say('m2', ' !NEW ')])).toEqual([done, done])
      const restarted = h.openSeam()
      cleanups.push(() => restarted.dispose('connectors_disabled'))
      expect(await say('m2', ' !NEW ', { seam: restarted })).toEqual(done)
      expect(h.clears).toEqual([chat])
      expect((await said()).at(-1)).toBe('Context cleared')
      expect(h.textsIn(chat)).toEqual(heard)
      expect(linkOf().sessionId).toBe(chat)
      h.runWorkerReportTurn(chat, 'The worker is done')
      await h.waitOwed('telegram:77', 'The worker is done')
    })

    it('is refused where `/clear` is, in the words of the app', async () => {
      const { h, say, linkOf, said } = setup()
      await say('m1', 'long job')
      const chat = linkOf().sessionId
      const lines = {
        turnActive: "The agent is still working. Run !new when it's done.",
        promptPending: "Answer the agent's question or approval, then run !new.",
        backgroundTasksRunning:
          'Wait for pending work and messages to finish before using this command.'
      } as const
      for (const why of ['turnActive', 'promptPending', 'backgroundTasksRunning'] as const) {
        h.holds.set(chat, why)
        expect(await say(why, '!new')).toEqual({ outcome: 'accepted', answered: true })
        expect(await said()).toContain(lines[why])
      }
      // Typed as the answer to that question, it is stored nowhere and the question stays open.
      const meta = {
        deliveryId: 'm4',
        asker: ownerSays('!new'),
        reply: { account: 'telegram:77' }
      }
      const key = { source: 'telegram' as const, externalId: DM }
      const typed = () => h.seam.answer(h.host, key, 'q1', { text: '!new' }, meta)
      expect(await typed()).toEqual({ outcome: 'refused', reason: 'prompt_unsupported' })
      expect(h.textsIn(chat)).toHaveLength(1)
      expect(h.clears).toEqual([])
      // One `/clear` passes over is gone with the chat's context.
      h.holds.clear()
      meta.deliveryId = 'm5'
      expect(await typed()).toMatchObject({ outcome: 'accepted' })
      expect(h.clears).toEqual([chat])
    })

    it('sent by the cloud, never clears the Home chat, nor twice for one delivery', async () => {
      const { h, linkOf, said } = setup()
      h.seedLegacyBotChatLink('telegram', DM)
      const key = { source: 'telegram' as const, externalId: DM }
      const send = (
        id: string,
        reply: { account: string } | undefined = { account: 'telegram:77' }
      ) => h.seam.send(h.host, key, id, { text: '!new', asker: ownerSays('!new'), reply })
      // A cloud that takes no notes: refused, and no words for the agent.
      expect(
        await h.seam.send(h.host, key, 'd0', { text: '!new', asker: ownerSays('!new') })
      ).toEqual({ outcome: 'refused', reason: 'agent_not_reachable' })
      expect(h.clears).toEqual([])
      const unsaid = vi
        .spyOn(disconnectReplies, 'enqueueLocalFilledReply')
        .mockRejectedValueOnce(new Error('disk'))
      expect(await send('d1')).toMatchObject({ outcome: 'accepted', cleared: true })
      unsaid.mockRestore()
      const { sessionId, bot } = linkOf()
      expect([bot?.kind, sessionId === HOME_CHAT_ID]).toEqual(['bot', false])
      await send('d2')
      h.runOrcaTypedTurn(sessionId, 'newer words', 'Noted')
      expect(await send('d1')).toMatchObject({ cleared: true })
      expect(h.clears).toEqual([sessionId, sessionId])
      expect(await said()).toEqual(['Context cleared'])
      // A plugin's inbox sends one that Orca quit in again under another id.
      const plugin = { source: 'plugin' as const, externalId: 'chat:a1:c1:direct' }
      const message = { asker: ownerSays('!new'), reply: { account: 'plugin:a1' } }
      const target = { kind: 'bot' as const, botId: 'bot-scout' }
      const input = { ...message, agent: 'claude' as const, target, prompt: '!new' }
      await h.seam.start(h.host, plugin, 'c1/m1', input)
      await h.seam.send(h.host, plugin, 'c1/m1/2', { ...message, text: '!new' })
      expect(h.clears).toHaveLength(3)
    })

    it('opens the first chat of a direct message, and is an ordinary message anywhere else', async () => {
      const { h, say, linkOf } = setup()
      h.seedLegacyBotChatLink('telegram', DM)
      await say('m1', '/new')
      // Never the Home Chat, as for any message there.
      expect(linkOf().bot?.kind).toBe('bot')
      const chat = linkOf().sessionId
      expect(h.clears).toEqual([chat])
      const topic = 'telegram:77:501:topic:9'
      await say('p1', 'topic talk', { externalId: topic })
      await say('p2', '!new', { externalId: topic })
      await say('m2', '!new please look')
      await say('m3', '/clear')
      await say('m4', '!new', { images: ['/tmp/shot.png'] })
      expect(h.clears).toEqual([chat])
      expect(h.textsIn(chat).join()).toContain('!new please look')
    })

    const DONE = 'Context compacted'
    const CUT = 'Compaction completion is unconfirmed.'

    it('hands `!compact` to the chat as its own command, waiting in line, in a topic too', async () => {
      const { h, say, linkOf } = setup()
      const topic = 'telegram:77:501:topic:9'
      expect(await say('m1', '!compact')).toEqual({ outcome: 'accepted', command: true })
      await say('m2', ' /COMPACT  keep the login part ')
      await say('p1', '!compact', { externalId: topic })
      const queued = { sessionId: linkOf().sessionId, delivery: 'queue-if-active' }
      const compact = { name: 'compact' }
      expect(h.sent).toEqual([
        { ...queued, command: compact },
        { ...queued, command: { ...compact, instructions: 'keep the login part' } },
        { ...queued, command: compact, sessionId: linkOf(topic).sessionId }
      ])
    })

    it('neither compacts the Home chat of an old direct message nor moves it off that chat', async () => {
      const { h, say, linkOf, said } = setup()
      h.seedLegacyBotChatLink('telegram', DM)
      const old = linkOf()
      expect(await say('m1', '!compact')).toEqual({ outcome: 'accepted', answered: true })
      const key = { source: 'telegram' as const, externalId: DM }
      const cloud = { text: '!compact', asker: ownerSays('!compact') }
      await h.seam.send(h.host, key, 'd1', { ...cloud, reply: { account: 'telegram:77' } })
      expect(await said()).toEqual(["The command didn't run.", "The command didn't run."])
      expect(h.sent).toEqual([])
      expect(linkOf()).toEqual(old)
    })

    it('says once how each `!compact` went, and keeps nothing of it', async () => {
      const { h, say, linkOf, said } = setup()
      await say('m1', '!compact')
      const chat = linkOf().sessionId
      const first = h.runLatest(chat)
      await say('m2', '!compact')
      expect(linkOf().compacting?.map((each) => each.deliveryId)).toEqual(['m1', 'm2'])
      first.end('success')
      await h.waitOwed('telegram:77', DONE)
      await vi.waitFor(() => expect(linkOf().compacting).toHaveLength(1))
      const why = 'the service is busy'
      h.runLatest(chat).end('failure', {
        failure: { kind: 'compactionFailed', detail: { text: why, audience: 'person' } }
      })
      await vi.waitFor(() => expect(linkOf().compacting).toBeUndefined())
      // Pi and OMP end well with a warning when there was nothing to do.
      await say('m3', '!compact')
      h.runLatest(chat).end('success', { tone: 'warning', text: 'Nothing to compact' })
      await vi.waitFor(() => expect(linkOf().compacting).toBeUndefined())
      h.published(chat)
      expect(await said()).toEqual([DONE, expect.stringContaining(why), 'Nothing to compact'])
    })

    it('tells the other chats when one line cannot be saved, and that one with the next message', async () => {
      const { h, say, linkOf, said } = setup()
      const topic = 'telegram:77:501:topic:9'
      const save = h.replyJournal.enqueueFilled!
      await say('m1', '!compact')
      await say('p1', '!compact', { externalId: topic })
      const broken = vi.spyOn(h.replyJournal, 'enqueueFilled').mockImplementation(async (row) => {
        if (row.deliveryId === 'm1') {
          throw new Error('disk')
        }
        return save(row)
      })
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      h.runLatest(linkOf().sessionId).end('success')
      h.runLatest(linkOf(topic).sessionId).end('success')
      await vi.waitFor(() => expect(linkOf(topic).compacting).toBeUndefined())
      expect(linkOf().compacting).toHaveLength(1)
      broken.mockRestore()
      await say('p2', 'hello', { externalId: topic })
      await vi.waitFor(() => expect(linkOf().compacting).toBeUndefined())
      expect(await said()).toEqual(expect.arrayContaining([DONE, DONE]))
    })

    it('says so when the agent cannot compact, and still takes the next message', async () => {
      const { h, say, linkOf, said } = setup()
      h.can.compact = false
      expect(await say('m1', '!compact')).toEqual({ outcome: 'accepted', answered: true })
      expect(h.sent).toEqual([])
      expect((await said()).join()).toContain("This command isn't available in Codex chats")
      const chat = linkOf().sessionId
      expect(await say('m2', 'hello')).toEqual({ outcome: 'accepted' })
      expect(h.textsIn(chat).join()).toContain('hello')
    })

    it.each([true, false])(
      'keeps what runs in Orca out of the chat app when `!compact` comes meanwhile (refused: %s)',
      async (isRefused) => {
        const { h, say, linkOf, said } = setup()
        await say('m1', 'hello')
        const chat = linkOf().sessionId
        h.runLatest(chat).reply('Hi')
        const events: ConversationEvent[] = []
        const hear = (event: ConversationSnapshot | ConversationEvent) =>
          void (event.kind !== 'snapshot' && events.push(event))
        cleanups.push(h.seam.watch({ ...h.host, localBridge: true }, hear))
        h.typeInOrca(chat, 'a note typed in Orca')
        const typed = h.runLatest(chat)
        const { lastTurn } = linkOf()
        const gate = Promise.withResolvers<void>()
        h.onNextAdmit(() => gate.promise)
        const sending = say('m2', '!compact')
        await vi.waitFor(() => expect(h.sent).toHaveLength(2))
        typed.again()
        cleanups.push(h.seam.watch({ ...h.host, localBridge: true }, hear))
        // A helper this turn starts reports to Orca.
        expect(h.seam.conversationTurn(h.host.chat, chat)).toBe(false)
        if (isRefused) {
          h.refusals.push(
            refuse('agent_session_operation_invalid', { reason: 'backgroundTasksRunning' }, 'Wait.')
          )
        }
        gate.resolve()
        h.onNextAdmit(async () => {})
        await sending
        typed.again()
        expect(h.seam.conversationTurn(h.host.chat, chat)).toBe(false)
        typed.reply('Only for Orca')
        if (!isRefused) {
          h.runLatest(chat).end('success')
          await h.waitOwed('telegram:77', DONE)
        }
        expect(linkOf().lastTurn).toBe(lastTurn)
        h.runOrcaTypedTurn(chat, 'another note', 'Also only for Orca')
        // A worker's report is owed there, and comes after both.
        h.runWorkerReportTurn(chat, 'The worker is done')
        await h.waitOwed('telegram:77', 'The worker is done')
        expect((await said()).join()).not.toMatch(/only for orca/i)
        expect(JSON.stringify(events)).not.toMatch(/only for orca/i)
      }
    )

    it('leaves the next message after `!compact` its own turn, however quick that was', async () => {
      const { h, say, linkOf } = setup()
      const events: ConversationEvent[] = []
      await say('m1', '!compact')
      const chat = linkOf().sessionId
      cleanups.push(
        h.seam.watch({ ...h.host, localBridge: true }, (event) => {
          void (event.kind !== 'snapshot' && events.push(event))
        })
      )
      h.runLatest(chat).end('success')
      // The turn names the delivery sent before it by the clock both are dated with.
      vi.spyOn(HOST_CLOCK, 'now').mockImplementation(h.getNow)
      await say('m2', 'fix the login')
      h.runLatest(chat).reply('Fixed')
      const started = events.filter((event) => event.kind === 'turn-started')
      expect(started).toEqual([expect.objectContaining({ deliveryId: 'm2' })])
    })

    it('takes a `!compact` typed at an open question once, and leaves the question open', async () => {
      const { h, say, linkOf } = setup()
      await say('m1', 'long job')
      h.holds.set(linkOf().sessionId, 'promptPending')
      const text = '!compact'
      const place = { kind: 'direct_message' as const, id: '501' }
      const asker = { userId: '501', role: 'owner' as const, place, text, context: [] }
      const key = { source: 'telegram' as const, externalId: DM }
      const meta = { deliveryId: 'm2', asker, reply: { account: 'telegram:77' } }
      expect(await h.seam.answer(h.host, key, 'q1', { text }, meta)).toEqual({
        outcome: 'refused',
        reason: 'prompt_unsupported'
      })
      expect(h.sent.map((each) => each.command)).toEqual([undefined, { name: 'compact' }])
    })

    it('tells a cloud that reconnects in the middle of `!compact` of no turn', async () => {
      const { h, say, linkOf } = setup()
      await say('m1', '!compact')
      h.runLatest(linkOf().sessionId)
      const heard: (ConversationSnapshot | ConversationEvent)[] = []
      cleanups.push(h.seam.watch(h.host, (event) => heard.push(event)))
      cleanups.push(h.seam.watch({ ...h.host, localBridge: true }, (event) => heard.push(event)))
      const told = heard.flatMap((event) => (event.kind === 'snapshot' ? event.conversations : []))
      expect(told.length).toBeGreaterThan(0)
      expect(told.every((each) => !each.working && each.turnId === null)).toBe(true)
    })

    it('goes on after a restart: waits for one still in line, says a lost one was cut off', async () => {
      const { h, say, linkOf, said } = setup()
      await say('m1', '!compact')
      const [entry] = linkOf().compacting!
      h.seam.dispose('connectors_disabled')
      h.cards.set(entry!.messageId, { state: 'waiting', holdReason: null })
      const waiting = h.openSeam()
      // It waits in line, then leaves it with no turn yet. A second look comes only once the first
      // has ended, and none says anything.
      for (const looks of [1, 2, 3, 4]) {
        const place = `place:${entry!.messageId}`
        await vi.waitFor(() => expect(h.steps.filter((s) => s === place)).toHaveLength(looks))
        void (looks === 2 && h.cards.clear())
        h.published(entry!.sessionId)
      }
      expect(await said()).toEqual([])
      expect(linkOf().compacting).toHaveLength(1)
      waiting.dispose('connectors_disabled')
      h.starting.clear()
      const restarted = h.openSeam()
      cleanups.push(() => restarted.dispose('connectors_disabled'))
      await h.waitOwed('telegram:77', CUT)
      await vi.waitFor(() => expect(linkOf().compacting).toBeUndefined())
      expect(await said()).toEqual([CUT])
    })

    it('takes one that a plugin sends again after a restart as the one it was', async () => {
      const { h } = setup()
      const key = { source: 'plugin' as const, externalId: 'chat:a1:c1:direct' }
      const message = { asker: ownerSays('!compact'), reply: { account: 'plugin:a1' } }
      const target = { kind: 'bot' as const, botId: 'bot-scout' }
      await h.seam.start(h.host, key, 'c1/m1', {
        ...message,
        agent: 'codex',
        target,
        prompt: '!compact'
      })
      expect(h.sent).toHaveLength(1)
      h.seam.dispose('connectors_disabled')
      const restarted = h.openSeam()
      cleanups.push(() => restarted.dispose('connectors_disabled'))
      const again = await restarted.send(h.host, key, 'c1/m1/2', { ...message, text: '!compact' })
      expect(again).toEqual({ outcome: 'accepted', command: true })
      expect(h.sent).toHaveLength(1)
    })

    it('takes back one the chat could not start and holds, and says so', async () => {
      const { h, say, linkOf, said } = setup()
      await say('m1', '!compact')
      const { messageId } = linkOf().compacting![0]!
      h.cards.set(messageId, { state: 'waiting', holdReason: 'send_failed' })
      h.published(linkOf().sessionId)
      await vi.waitFor(() => expect(linkOf().compacting).toBeUndefined())
      expect(await said()).toEqual(["The command didn't run."])
      expect(h.cards.has(messageId)).toBe(false)
    })

    it('forgets it on disk before its line goes out, and with a chat that is deleted', async () => {
      const { h, say, linkOf, said } = setup()
      await say('m1', '!compact')
      const chat = linkOf().sessionId
      h.runLatest(chat).end('success')
      await vi.waitFor(() => expect(h.steps.at(-1)).toBe('filled'))
      expect(h.steps.at(-2)).toBe(`saved:${chat}`)
      await say('m2', '!compact')
      const first = `place:${linkOf().compacting![0]!.messageId}`
      await vi.waitFor(() => expect(h.steps).toContain(first))
      h.deleteChat(chat)
      await vi.waitFor(() => expect(linkOf().compacting).toBeUndefined())
      expect(await said()).toEqual([DONE])
    })

    it('compacts a chat not opened since Orca started, and says why when it cannot now', async () => {
      const { h, say, linkOf, said } = setup()
      h.setLoaded(false)
      await say('m1', '!compact')
      expect(h.sent.at(-1)?.command).toEqual({ name: 'compact' })
      h.setLoaded(true)
      h.runLatest(linkOf().sessionId).end('success')
      await h.waitOwed('telegram:77', DONE)
      h.refusals.push(
        refuse('agent_session_operation_invalid', { reason: 'promptPending' }, 'Wait.')
      )
      expect(await say('m2', '!compact')).toEqual({ outcome: 'accepted', answered: true })
      expect((await said()).join()).toContain('then run !compact.')
      expect(linkOf().compacting).toBeUndefined()
    })

    it('says no to `!compact` with words an agent takes none of, also at an open question', async () => {
      const { h, say, said } = setup()
      await say('m1', 'long job')
      h.can.compactInstructions = false
      const sent = h.sent.length
      const text = '!compact keep the login part'
      expect(await say('m3', text)).toEqual({ outcome: 'accepted', answered: true })
      expect(await said()).toContain('Use !compact without arguments.')
      const place = { kind: 'direct_message' as const, id: '501' }
      const asker = { userId: '501', role: 'owner' as const, place, text, context: [] }
      const key = { source: 'telegram' as const, externalId: DM }
      const meta = { deliveryId: 'm2', asker, reply: { account: 'telegram:77' } }
      expect(await h.seam.answer(h.host, key, 'q1', { text }, meta)).toEqual({
        outcome: 'refused',
        reason: 'prompt_unsupported'
      })
      expect(h.sent).toHaveLength(sent)
    })

    it('reads `!compact` with a picture or a file as an ordinary message', async () => {
      const { h, say } = setup()
      await say('m1', '!compact\n[image: plan.png, file F1]')
      expect(h.sent).toEqual([expect.objectContaining({ command: undefined })])
    })
  })
})
