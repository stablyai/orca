import { afterEach, describe, expect, it } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { reserveThreadMuteSave } from '../connector-cloud/connector-thread-mute-saves'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { LarkBridge } from './lark-bridge'
import { LarkChatModeCache, type LarkChatModeClient } from './lark-chat-mode'
import type { LarkAppCredential } from './lark-credential-store'
import { LarkApiError, type LarkRawRecord } from './lark-http-transport'
import { larkConversationExternalId } from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import { LarkRouter, type LarkRoutedMessage } from './lark-router'
import { LarkStateStore } from './lark-state-store'
import type { LarkInboundMessageEvent } from './lark-ws-events'

const APP_A = 'cli_a1b2c3d4e5f60001'
const NOW = 1_700_000_000_000

function makeApp(overrides: Partial<LarkAppCredential> = {}): LarkAppCredential {
  return {
    appId: APP_A,
    appSecret: 'sec_a',
    region: 'feishu',
    botId: 'bot_1',
    installationId: 'inst_1',
    botOpenId: 'ou_bot_1',
    botName: 'Scout',
    ownerOpenId: 'ou_owner',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: 'bot_1',
    name: 'Scout',
    hostId: 'local',
    folder: 'scout',
    folderWorkspaceId: 'w1',
    agent: 'codex',
    avatar: null,
    paused: false,
    permissionMode: 'ask',
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    slack: null,
    chatSessionId: null,
    linear: null,
    github: null,
    createdAt: 1,
    updatedAt: 1,
    larkApps: [{ appId: APP_A, region: 'feishu' }],
    members: [{ id: 'oc_grp', name: 'Ops', source: 'lark', workspaceId: APP_A, kind: 'group' }],
    larkGroupRegexTriggers: [
      { appId: APP_A, chatId: 'oc_grp', chatName: 'Ops', enabled: true, pattern: '^告警' }
    ],
    ...overrides
  }
}

function makeGroupMessage(messageId: string, text = '告警：主群异常'): LarkInboundMessageEvent {
  return {
    appId: APP_A,
    messageId,
    chatId: 'oc_grp',
    chatType: 'group',
    msgType: 'text',
    content: JSON.stringify({ text }),
    senderOpenId: 'ou_member',
    senderType: 'user',
    mentions: []
  }
}

function make503(): LarkApiError {
  return new LarkApiError({
    httpStatus: 503,
    code: null,
    apiMessage: 'service unavailable',
    path: '/open-apis/im/v1/chats/oc_grp'
  })
}

type RestStubOverrides = {
  getMessage?: (id: string) => Promise<unknown[]>
  replyMessage?: (input: {
    messageId: string
    replyInThread?: boolean
  }) => Promise<{ messageId: string; threadId?: string }>
  addReaction?: (messageId: string) => Promise<{ reactionId: string }>
}

function makeRestStub(ops: string[], overrides: RestStubOverrides = {}): LarkRestClient {
  const defaultMsg = (id: string) => [
    {
      messageId: id,
      chatId: 'oc_grp',
      senderId: 'ou_owner',
      senderType: 'user',
      msgType: 'text',
      content: JSON.stringify({ text: 'quoted context' })
    }
  ]
  const stub = {
    authedGet: async () => ({ data: { chat_mode: 'group', group_message_type: 'chat' } }),
    getMessage: overrides.getMessage ?? (async (id: string) => defaultMsg(id)),
    addReaction:
      overrides.addReaction ??
      (async (id: string) => (ops.push(`react:${id}`), { reactionId: 'rx_1' })),
    deleteReaction: async (id: string) => void ops.push(`delReact:${id}`),
    deleteMessage: async (id: string) => void ops.push(`delMsg:${id}`),
    replyMessage:
      overrides.replyMessage ??
      (async ({ messageId, replyInThread }: { messageId: string; replyInThread?: boolean }) => {
        ops.push(`reply:${messageId}:t=${String(replyInThread)}`)
        return { messageId: `om_status_${messageId}`, threadId: `omt_${messageId}` }
      }),
    sendMessage: async () => (ops.push('send'), { messageId: 'om_sent_1' }),
    patchMessage: async () => void ops.push('patch'),
    patchCardMessage: async (id: string) => void ops.push(`patchCard:${id}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements only the LarkRestClient methods exercised by LarkBridge dispatch.
  return stub as never
}

function deferredQuote(messageId: string, chatId: string, text: string) {
  const gate = Promise.withResolvers<unknown[]>()
  const payload = [
    {
      messageId,
      chatId,
      senderId: 'ou_owner',
      senderType: 'user',
      msgType: 'text',
      content: JSON.stringify({ text })
    }
  ]
  return { getMessage: () => gate.promise, release: () => gate.resolve(payload) }
}

function makeSeamStub(onAccept: (id: string) => void): ExternalConversationSeam {
  const stub = {
    watch: () => () => {},
    start: async (
      _h: unknown,
      _k: unknown,
      id: string,
      _i: unknown,
      prepare: () => Promise<unknown>
    ) => {
      const prepared = await prepare()
      if (typeof prepared === 'object' && prepared !== null && 'outcome' in prepared) {
        return { initial: prepared }
      }
      onAccept(id)
      return { initial: { outcome: 'accepted' as const, inTurn: false } }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements only watch/start exercised by LarkBridge dispatch.
  return stub as never
}

describe('LarkChatModeCache and bounded regex chat-mode retries', () => {
  const stores: LarkStateStore[] = []
  const newStore = (): LarkStateStore => {
    const store = new LarkStateStore(':memory:')
    stores.push(store)
    return store
  }

  afterEach(() => {
    for (const store of stores.splice(0)) {
      store.close()
    }
  })

  it('never caches positive normal-group checks so in-place conversion to topic blocks immediately', async () => {
    const stateStore = newStore()
    let nowMs = NOW
    let meta: Record<string, string> = { chat_mode: 'group', group_message_type: 'chat' }
    let calls = 0
    const client: LarkChatModeClient = {
      authedGet: async () => {
        calls += 1
        return { data: meta }
      }
    }
    const app = makeApp()
    const bot = makeBot()
    const routed: LarkRoutedMessage[] = []
    const router = new LarkRouter({
      stateStore,
      getApp: (id) => (id === APP_A ? app : null),
      getBot: () => bot,
      getClient: (id) => (id === APP_A ? client : null),
      onAuthorizedMessage: async (msg) => void routed.push(msg),
      sendNotice: async () => true,
      now: () => nowMs
    })

    // Normal group wakes on matching message, and concurrent bursts coalesce to 1 live call.
    await Promise.all([
      router.handleMessage(makeGroupMessage('om_before_convert_a')),
      router.handleMessage(makeGroupMessage('om_before_convert_b'))
    ])
    expect(routed).toHaveLength(2)
    expect(routed[0]?.regexTriggered).toBe(true)
    expect(routed[1]?.regexTriggered).toBe(true)
    expect(calls).toBe(1)

    // In-place conversion to thread/topic at the exact same timestamp (0ms later) blocks immediately.
    meta = { chat_mode: 'group', group_message_type: 'thread' }
    await router.handleMessage(makeGroupMessage('om_after_convert_thread'))
    expect(routed).toHaveLength(2)
    expect(calls).toBe(2)

    // Confirmed non-normal stays negative-cached for 30s to avoid repeated REST calls on topic groups.
    await router.handleMessage(makeGroupMessage('om_cached_non_normal'))
    expect(routed).toHaveLength(2)
    expect(calls).toBe(2)

    // After 30s TTL, negative cache expires and re-checks live.
    nowMs += 31_000
    meta = { chat_mode: 'topic' }
    await router.handleMessage(makeGroupMessage('om_after_neg_ttl'))
    expect(routed).toHaveLength(2)
    expect(calls).toBe(3)
  })

  it('isolates retired client lookups from successor installations and never releases successor seen marks', async () => {
    const stateStore = newStore()
    let currentApp = makeApp({ installationId: 'inst_1' })
    const bot = makeBot()
    const routed: LarkRoutedMessage[] = []
    const unasked: (string | undefined)[] = []

    const oldLookupEntered = Promise.withResolvers<void>()
    let resolveOldLookup!: (value: LarkRawRecord) => void
    let rejectOldLookup!: (err: unknown) => void
    let oldLookupCalls = 0
    const client1: LarkChatModeClient = {
      authedGet: () => {
        oldLookupCalls += 1
        if (oldLookupCalls === 1) {
          oldLookupEntered.resolve()
        }
        return new Promise<LarkRawRecord>((resolve, reject) => {
          resolveOldLookup = resolve
          rejectOldLookup = reject
        })
      }
    }
    const newLookupEntered = Promise.withResolvers<void>()
    const releaseNewLookup = Promise.withResolvers<LarkRawRecord>()
    let client2Calls = 0
    const client2: LarkChatModeClient = {
      authedGet: async () => {
        client2Calls += 1
        if (client2Calls === 1) {
          newLookupEntered.resolve()
          return releaseNewLookup.promise
        }
        return { data: { chat_mode: 'group', group_message_type: 'chat' } }
      }
    }
    let activeClient: LarkChatModeClient | null = client1

    const router = new LarkRouter({
      stateStore,
      getApp: (id) => (id === APP_A ? currentApp : null),
      getBot: () => bot,
      getClient: (id) => (id === APP_A ? activeClient : null),
      chatModeRetryDelaysMs: [1, 1],
      onAuthorizedMessage: async (msg) => void routed.push(msg),
      onUnaskedMessage: async (heard) => void unasked.push(heard.app.installationId),
      sendNotice: async () => true,
      now: () => NOW
    })

    // Connection 1 starts handling om_rebind while its chat-mode lookup hangs.
    expect(stateStore.markMessageSeen(APP_A, 'om_rebind', NOW)).toBe(true)
    const oldHandle = router.handleMessage(makeGroupMessage('om_rebind'))
    await oldLookupEntered.promise
    expect(oldLookupCalls).toBe(1)

    // Teardown + reconnect as installation 2 with client2; clearAppMemory must clear starting so inst_2 is not blocked.
    router.clearAppMemory(APP_A)
    stateStore.purgeApp(APP_A)
    currentApp = makeApp({ installationId: 'inst_2' })
    activeClient = client2

    expect(stateStore.markMessageSeen(APP_A, 'om_rebind', NOW + 100)).toBe(true)
    const newHandle = router.handleMessage(makeGroupMessage('om_rebind'))
    await newLookupEntered.promise
    expect(client2Calls).toBe(1)

    // Old lookup settles late while inst_2 is still in-flight: must NOT retry, wake, fire unasked,
    // release inst_2's seen mark, OR delete inst_2's active starting entry.
    rejectOldLookup(make503())
    await oldHandle
    expect(routed).toHaveLength(0)
    expect(unasked).toEqual([])
    expect(oldLookupCalls).toBe(1)
    expect(stateStore.markMessageSeen(APP_A, 'om_rebind', NOW + 200)).toBe(false)

    // A reply referencing om_rebind on inst_2 must still wait behind inst_2's active starting entry.
    const replyHandle = router.handleMessage({
      ...makeGroupMessage('om_rebind_reply', '@_user_1 follow up'),
      rootId: 'om_rebind',
      mentions: [{ key: '@_user_1', openId: 'ou_bot_1', name: 'Scout' }]
    })
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    expect(routed).toHaveLength(0)

    releaseNewLookup.resolve({ data: { chat_mode: 'group', group_message_type: 'chat' } })
    await Promise.all([newHandle, replyHandle])
    expect(routed.map((m) => [m.app.installationId, m.event.messageId])).toEqual([
      ['inst_2', 'om_rebind'],
      ['inst_2', 'om_rebind_reply']
    ])
    expect(unasked).toEqual([])
    expect(client2Calls).toBe(1)
    expect(stateStore.markMessageSeen(APP_A, 'om_rebind', NOW + 300)).toBe(false)

    // Separately verify WeakMap client isolation even when clearApp was not called before swapping clients.
    const cache = new LarkChatModeCache()
    let swappedClient: LarkChatModeClient = client1
    const pendingOnOldClient = cache.checkNormalGroup(() => swappedClient, APP_A, 'oc_swap')
    swappedClient = client2
    resolveOldLookup({ data: { chat_mode: 'topic' } })
    expect(await pendingOnOldClient).toBe('invalidated')
    expect(await cache.checkNormalGroup(() => swappedClient, APP_A, 'oc_swap')).toBe('normal')
  })

  it('retries transient chat-mode failures in-process after WS ACK and re-checks auth, pause, rule, and connection', async () => {
    const stateStore = newStore()
    let app = makeApp()
    let bot = makeBot()
    const routed: LarkRoutedMessage[] = []
    let failuresLeft = 2
    let getCalls = 0
    let onFirstFailure: (() => void) | null = null

    const client: LarkChatModeClient = {
      authedGet: async () => {
        getCalls += 1
        if (failuresLeft > 0) {
          failuresLeft -= 1
          const hook = onFirstFailure
          onFirstFailure = null
          hook?.()
          throw make503()
        }
        return { data: { chat_mode: 'group', group_message_type: 'chat' } }
      }
    }

    const router = new LarkRouter({
      stateStore,
      getApp: (id) => (id === APP_A ? app : null),
      getBot: () => bot,
      getClient: (id) => (id === APP_A ? client : null),
      chatModeRetryDelaysMs: [1, 1],
      onAuthorizedMessage: async (msg) => void routed.push(msg),
      sendNotice: async () => true,
      now: () => NOW
    })

    // 1) Transient 503 x2 then recovery on attempt 3 wakes ONCE without platform redelivery and keeps seen mark.
    expect(stateStore.markMessageSeen(APP_A, 'om_recover', NOW)).toBe(true)
    await router.handleMessage(makeGroupMessage('om_recover'))
    expect(getCalls).toBe(3)
    expect(routed).toHaveLength(1)
    expect(stateStore.markMessageSeen(APP_A, 'om_recover', NOW + 10)).toBe(false)

    // 2) Rule cleared during retry backoff aborts immediately even though REST would succeed on attempt 2.
    getCalls = 0
    failuresLeft = 1
    onFirstFailure = () => {
      bot = { ...bot, larkGroupRegexTriggers: [] }
    }
    await router.handleMessage(makeGroupMessage('om_rule_cleared'))
    expect(getCalls).toBe(1)
    expect(routed).toHaveLength(1)

    // 3) Bot paused during retry backoff aborts immediately.
    bot = makeBot()
    getCalls = 0
    failuresLeft = 1
    onFirstFailure = () => {
      bot = { ...bot, paused: true }
    }
    await router.handleMessage(makeGroupMessage('om_paused'))
    expect(getCalls).toBe(1)
    expect(routed).toHaveLength(1)

    // 4) Group/member authorization revoked during retry backoff aborts immediately.
    bot = makeBot()
    getCalls = 0
    failuresLeft = 1
    onFirstFailure = () => {
      bot = { ...bot, members: [] }
    }
    await router.handleMessage(makeGroupMessage('om_auth_revoked'))
    expect(getCalls).toBe(1)
    expect(routed).toHaveLength(1)

    // 5) Installation rotated during retry backoff aborts immediately.
    bot = makeBot()
    getCalls = 0
    failuresLeft = 1
    onFirstFailure = () => {
      app = makeApp({ installationId: 'inst_rotated' })
    }
    await router.handleMessage(makeGroupMessage('om_rebound'))
    expect(getCalls).toBe(1)
    expect(routed).toHaveLength(1)

    // 6) Continuous transient failure stops after bounded attempts (1 initial + 2 retries = 3) and fails closed.
    app = makeApp()
    bot = makeBot()
    getCalls = 0
    failuresLeft = 99
    await router.handleMessage(makeGroupMessage('om_exhausted'))
    expect(getCalls).toBe(3)
    expect(routed).toHaveLength(1)

    // 7) Terminal non-normal group stops after 1 attempt without retrying.
    let topicCalls = 0
    const topicClient: LarkChatModeClient = {
      authedGet: async () => {
        topicCalls += 1
        return { data: { chat_mode: 'topic' } }
      }
    }
    const topicRouter = new LarkRouter({
      stateStore,
      getApp: (id) => (id === APP_A ? app : null),
      getBot: () => bot,
      getClient: (id) => (id === APP_A ? topicClient : null),
      chatModeRetryDelaysMs: [1, 1],
      onAuthorizedMessage: async (msg) => void routed.push(msg),
      sendNotice: async () => true,
      now: () => NOW
    })
    await topicRouter.handleMessage(makeGroupMessage('om_topic_terminal'))
    expect(topicCalls).toBe(1)
    expect(routed).toHaveLength(1)
  })

  it('prevents a regex event rebound after mode confirmation during recall/dispatch from reacting, opening a container, or writing wrong-bot state on the new installation', async () => {
    const stateStore = newStore()
    const bot1 = makeBot({ id: 'bot_1', name: 'Scout 1' })
    const bot2 = makeBot({ id: 'bot_2', name: 'Scout 2', larkGroupRegexTriggers: [] })
    const bots = new Map<string, Bot>([
      [bot1.id, bot1],
      [bot2.id, bot2]
    ])
    let currentApp = makeApp({ installationId: 'inst_1', botId: bot1.id })

    const client1Ops: string[] = []
    const client2Ops: string[] = []
    const client1 = makeRestStub(client1Ops)
    const client2 = makeRestStub(client2Ops)
    let activeClient: LarkRestClient | null = client1

    const seamCalls: string[] = []
    const seam = makeSeamStub((id) => void seamCalls.push(id))

    let releaseRecall!: (gone: boolean) => void
    let recallStarted = false
    let router!: LarkRouter
    const bridge = new LarkBridge({
      seam: () => seam,
      host: () => ({}),
      stateStore,
      getClient: (id) => (id === APP_A ? activeClient : null),
      listConnectedAppIds: () => (activeClient ? [APP_A] : []),
      getBotNameForApp: () => bots.get(currentApp.botId)?.name ?? 'Scout',
      getRouter: () => router,
      getInstallationId: (id) => (id === APP_A ? currentApp.installationId : undefined),
      now: () => NOW
    })

    router = new LarkRouter({
      stateStore,
      getApp: (id) => (id === APP_A ? currentApp : null),
      getBot: (id) => bots.get(id) ?? null,
      getClient: (id) => (id === APP_A ? activeClient : null),
      isMessageGone: () => {
        recallStarted = true
        return new Promise<boolean>((resolve) => {
          releaseRecall = resolve
        })
      },
      onAuthorizedMessage: (msg) => bridge.dispatchInbound(msg),
      sendNotice: async () => true,
      now: () => NOW
    })

    // 1) Chat-mode check succeeds on inst_1/bot_1, then handleMessage suspends awaiting recall check.
    const pending = router.handleMessage(makeGroupMessage('om_rebind_recall'))
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    expect(recallStarted).toBe(true)

    // 2) While recall check is pending, same appId rebinds to inst_2/bot_2 with client2.
    router.clearAppMemory(APP_A)
    bridge.clearApp(APP_A)
    stateStore.purgeApp(APP_A)
    currentApp = makeApp({ installationId: 'inst_2', botId: bot2.id })
    activeClient = client2

    // 3) Recall check finishes returning false: old event must NOT react, open a reply container,
    //    or persist a bot_1 thread under the new installation.
    releaseRecall(false)
    await pending

    expect(client2Ops).toEqual([])
    expect(stateStore.listThreadsForApp(APP_A)).toEqual([])
    expect(seamCalls).toEqual([])

    // 4) Even if bridge.dispatchInbound is invoked directly with a stale routed message from inst_1,
    //    bridge refuses to borrow client2 or write bot_1 threads.
    await bridge.dispatchInbound({
      app: makeApp({ installationId: 'inst_1', botId: bot1.id }),
      bot: bot1,
      event: makeGroupMessage('om_stale_direct'),
      text: '告警：stale direct',
      role: 'member',
      isGroup: true,
      regexTriggered: true,
      teammateContext: []
    })
    expect(client2Ops).toEqual([])
    expect(stateStore.listThreadsForApp(APP_A)).toEqual([])

    // 5) Rebind during admission.evaluateThread (after chat-mode lookup already succeeded, awaiting mute save)
    //    aborts before recall check, reactions, or reply containers.
    currentApp = makeApp({ installationId: 'inst_3', botId: bot1.id })
    activeClient = client1
    recallStarted = false
    const releaseMuteSave = reserveThreadMuteSave({
      source: 'lark',
      externalId: larkConversationExternalId(APP_A, 'om_quoted_root')
    })
    const pendingAdmission = router.handleMessage({
      ...makeGroupMessage('om_rebind_admission'),
      rootId: 'om_quoted_root'
    })
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    expect(recallStarted).toBe(false)

    router.clearAppMemory(APP_A)
    bridge.clearApp(APP_A)
    stateStore.purgeApp(APP_A)
    currentApp = makeApp({ installationId: 'inst_4', botId: bot2.id })
    activeClient = client2
    releaseMuteSave()
    await pendingAdmission
    expect(recallStarted).toBe(false)
    expect(client2Ops).toEqual([])
    expect(stateStore.listThreadsForApp(APP_A)).toEqual([])
    expect(seamCalls).toEqual([])

    // 6) Rebind while openLarkGroupThread is in flight prevents persisting a bot_1 thread into stateStore.
    let releaseReply!: (v: { messageId: string; threadId: string }) => void
    const slowClient = makeRestStub([], {
      replyMessage: () =>
        new Promise<{ messageId: string; threadId: string }>((resolve) => {
          releaseReply = resolve
        })
    })
    currentApp = makeApp({ installationId: 'inst_5', botId: bot1.id })
    activeClient = slowClient
    const midOpen = bridge.dispatchInbound({
      app: makeApp({ installationId: 'inst_5', botId: bot1.id }),
      bot: bot1,
      event: { ...makeGroupMessage('om_rebind_mid_open'), threadId: 'omt_mid_open' },
      text: '告警：mid open',
      role: 'member',
      isGroup: true,
      regexTriggered: true,
      teammateContext: []
    })
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    bridge.clearApp(APP_A)
    stateStore.purgeApp(APP_A)
    currentApp = makeApp({ installationId: 'inst_6', botId: bot2.id })
    activeClient = client2
    releaseReply({ messageId: 'om_status_slow', threadId: 'omt_slow' })
    await midOpen
    expect(stateStore.listThreadsForApp(APP_A)).toEqual([])
    expect(client2Ops).toEqual([])
    expect(seamCalls).toEqual([])
  })

  it('continues DM/@mention dispatch on same-installation client refresh, rethrows stale errors, stops visible effects on rule/permission revocation, and isolates replyInThreadDisabled/orphan cards on rebind', async () => {
    const stateStore = newStore()
    let bot1 = makeBot({ id: 'bot_1', name: 'Scout 1' })
    const bot2 = makeBot({ id: 'bot_2', name: 'Scout 2', larkGroupRegexTriggers: [] })
    const getBot = (id: string): Bot | null =>
      id === bot1.id ? bot1 : id === bot2.id ? bot2 : null
    let currentApp = makeApp({ installationId: 'inst_1', botId: bot1.id })

    // 1) Same-installation client refresh during prepareLarkDispatchInput must NOT drop DM or @mention!
    const dmQuote = deferredQuote('om_parent_dm', 'oc_dm_1', 'earlier')
    const oldOps: string[] = []
    const refreshedOps: string[] = []
    const oldClient = makeRestStub(oldOps, { getMessage: dmQuote.getMessage })
    const refreshedClient = makeRestStub(refreshedOps)
    let activeClient: LarkRestClient | null = oldClient
    const seamAccepted: string[] = []
    const seam = makeSeamStub((id) => void seamAccepted.push(id))

    let router!: LarkRouter
    const sendOutcomes: string[] = []
    const bridge = new LarkBridge({
      seam: () => seam,
      host: () => ({}),
      stateStore,
      getClient: (id) => (id === APP_A ? activeClient : null),
      listConnectedAppIds: () => (activeClient ? [APP_A] : []),
      getBotNameForApp: () => getBot(currentApp.botId)?.name ?? 'Scout',
      getRouter: () => router,
      getInstallationId: (id) => (id === APP_A ? currentApp.installationId : undefined),
      onSendOutcome: (_appId, outcome) => void sendOutcomes.push(outcome),
      now: () => NOW
    })
    router = new LarkRouter({
      stateStore,
      getApp: (id) => (id === APP_A ? currentApp : null),
      getBot,
      getClient: (id) => (id === APP_A ? activeClient : null),
      onAuthorizedMessage: (msg) => bridge.dispatchInbound(msg),
      sendNotice: async () => true,
      now: () => NOW
    })

    const dmPending = router.handleMessage({
      appId: APP_A,
      messageId: 'om_dm_refresh',
      chatId: 'oc_dm_1',
      chatType: 'p2p',
      msgType: 'text',
      content: JSON.stringify({ text: 'hello dm' }),
      senderOpenId: 'ou_owner',
      senderType: 'user',
      parentId: 'om_parent_dm',
      mentions: []
    })
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    // Refresh REST client under the SAME installationId (e.g. credential re-save).
    activeClient = refreshedClient
    dmQuote.release()
    await dmPending
    expect(seamAccepted).toEqual(['om_dm_refresh'])
    expect(refreshedOps.some((op) => op.startsWith('react:om_dm_refresh'))).toBe(true)

    // Same-installation client refresh during a group @mention must also continue on refreshed client.
    const atQuote = deferredQuote('om_parent_at', 'oc_grp', 'earlier group msg')
    const atOldClient = makeRestStub([], { getMessage: atQuote.getMessage })
    const atRefreshedOps: string[] = []
    const atRefreshedClient = makeRestStub(atRefreshedOps)
    activeClient = atOldClient
    const atPending = router.handleMessage({
      appId: APP_A,
      messageId: 'om_at_refresh',
      chatId: 'oc_grp',
      chatType: 'group',
      msgType: 'text',
      content: JSON.stringify({ text: '@_user_1 check this' }),
      senderOpenId: 'ou_owner',
      senderType: 'user',
      parentId: 'om_parent_at',
      mentions: [{ key: '@_user_1', openId: 'ou_bot_1', name: 'Scout' }]
    })
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    activeClient = atRefreshedClient
    atQuote.release()
    await atPending
    expect(seamAccepted).toEqual(['om_dm_refresh', 'om_at_refresh'])
    expect(atRefreshedOps.some((op) => op.startsWith('react:om_at_refresh'))).toBe(true)

    // 2) Dispatch error after installation change must STILL rethrow (not swallow),
    //    without touching the replacement installation's client, metadata, or ack reactions.
    const inst2Ops: string[] = []
    const inst2Client = makeRestStub(inst2Ops)
    let failReply!: (err: Error) => void
    const failingOldClient = makeRestStub([], {
      replyMessage: () =>
        new Promise((_, reject) => {
          failReply = reject
        })
    })
    currentApp = makeApp({ installationId: 'inst_old', botId: bot1.id })
    activeClient = failingOldClient
    const failingDispatch = bridge.dispatchInbound({
      app: makeApp({ installationId: 'inst_old', botId: bot1.id }),
      bot: bot1,
      event: { ...makeGroupMessage('om_fail_rebound'), threadId: 'omt_fail_rebound' },
      text: '告警：err',
      role: 'member',
      isGroup: true,
      regexTriggered: true,
      teammateContext: []
    })
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    bridge.clearApp(APP_A)
    currentApp = makeApp({ installationId: 'inst_new', botId: bot2.id })
    activeClient = inst2Client
    failReply(new Error('network boom'))
    await expect(failingDispatch).rejects.toThrow('network boom')
    expect(inst2Ops).toEqual([])
    expect(sendOutcomes).toEqual([])

    // 3) Disabling regex rule while prepareLarkDispatchInput is pending prevents visible reaction/card.
    const revokedOps: string[] = []
    const revokedQuote = deferredQuote('om_parent_rx', 'oc_grp', 'parent')
    const revokedClient = makeRestStub(revokedOps, { getMessage: revokedQuote.getMessage })
    bot1 = makeBot({ id: 'bot_1', name: 'Scout 1' })
    currentApp = makeApp({ installationId: 'inst_revoke', botId: bot1.id })
    activeClient = revokedClient
    const revokedPending = router.handleMessage({
      ...makeGroupMessage('om_rx_revoked'),
      parentId: 'om_parent_rx'
    })
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    bot1 = {
      ...bot1,
      larkGroupRegexTriggers: [{ ...bot1.larkGroupRegexTriggers![0]!, enabled: false }]
    }
    revokedQuote.release()
    await revokedPending
    expect(revokedOps).toEqual([])
    expect(seamAccepted).toEqual(['om_dm_refresh', 'om_at_refresh'])

    // 4) Old installation reply_in_thread fallback completing after rebind must NOT write
    //    replyInThreadDisabled for the replacement installation, and must delete its orphan card via old client.
    const fallbackOldOps: string[] = []
    let releasePlainFallback!: (v: { messageId: string }) => void
    const fallbackOldClient = makeRestStub(fallbackOldOps, {
      replyMessage: (input) => {
        if (input.replyInThread) {
          return Promise.reject(
            new LarkApiError({
              httpStatus: 400,
              code: 230001,
              apiMessage: 'reply_in_thread not supported',
              path: '/open-apis/im/v1/messages/om_fb/reply'
            })
          )
        }
        return new Promise<{ messageId: string }>((resolve) => {
          releasePlainFallback = resolve
        })
      }
    })
    bot1 = makeBot({ id: 'bot_1', name: 'Scout 1' })
    currentApp = makeApp({ installationId: 'inst_fb_1', botId: bot1.id })
    activeClient = fallbackOldClient
    const fbPending = bridge.dispatchInbound({
      app: makeApp({ installationId: 'inst_fb_1', botId: bot1.id }),
      bot: bot1,
      event: { ...makeGroupMessage('om_fb'), threadId: 'omt_fb' },
      text: '告警：fallback',
      role: 'member',
      isGroup: true,
      regexTriggered: true,
      teammateContext: []
    })
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    bridge.clearApp(APP_A)
    stateStore.purgeApp(APP_A)
    currentApp = makeApp({ installationId: 'inst_fb_2', botId: bot2.id })
    activeClient = inst2Client
    releasePlainFallback({ messageId: 'om_orphan_card' })
    await fbPending
    expect(bridge.replyInThreadDisabled.has(`${APP_A}:oc_grp`)).toBe(false)
    expect(stateStore.listThreadsForApp(APP_A)).toEqual([])
    expect(fallbackOldOps).toContain('delMsg:om_orphan_card')
    expect(inst2Ops).toEqual([])

    // 5) r5056366484: cancelling regex eligibility during openOrReuseLarkContainer on SAME installation
    //    clears the OnIt ack reaction and deletes the pre-opened card.
    const cancelOps: string[] = []
    let releaseCancelReply!: (v: { messageId: string; threadId: string }) => void
    const cancelClient = makeRestStub(cancelOps, {
      replyMessage: () =>
        new Promise<{ messageId: string; threadId: string }>((resolve) => {
          releaseCancelReply = resolve
        })
    })
    bot1 = makeBot({ id: 'bot_1', name: 'Scout 1' })
    currentApp = makeApp({ installationId: 'inst_cancel', botId: bot1.id })
    activeClient = cancelClient
    const cancelContainer = bridge.dispatchInbound({
      app: currentApp,
      bot: bot1,
      event: { ...makeGroupMessage('om_cancel_container'), threadId: 'omt_cancel' },
      text: '告警：cancel container',
      role: 'member',
      isGroup: true,
      regexTriggered: true,
      teammateContext: []
    })
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    bot1 = {
      ...bot1,
      larkGroupRegexTriggers: [{ ...bot1.larkGroupRegexTriggers![0]!, enabled: false }]
    }
    releaseCancelReply({ messageId: 'om_card_cancel', threadId: 'omt_cancel' })
    await cancelContainer
    expect(cancelOps).toContain('delMsg:om_card_cancel')
    expect(cancelOps).toContain('delReact:om_cancel_container')

    // 6) r5056366491: cancelling regex eligibility while queued in openOrJoin (after container opened card)
    //    deletes the unowned pre-opened status card and clears the ack reaction on SAME installation.
    const queuedOps: string[] = []
    let releaseBlockerCard!: (v: { messageId: string; threadId?: string }) => void
    const queuedClient = makeRestStub(queuedOps, {
      replyMessage: (input) => {
        queuedOps.push(`reply:${input.messageId}`)
        if (input.messageId === 'om_blocker_msg') {
          return new Promise<{ messageId: string; threadId?: string }>((resolve) => {
            releaseBlockerCard = resolve
          })
        }
        return Promise.resolve({ messageId: 'om_preopened_card', threadId: 'omt_shared_q' })
      }
    })
    bot1 = makeBot({ id: 'bot_1', name: 'Scout 1' })
    currentApp = makeApp({ installationId: 'inst_queued', botId: bot1.id })
    activeClient = queuedClient
    stateStore.upsertThread({
      appId: APP_A,
      threadId: 'omt_shared_q',
      rootMessageId: 'om_blocker_msg',
      latestMessageId: 'om_blocker_msg',
      chatId: 'oc_grp',
      botId: bot1.id,
      now: NOW
    })
    // Message 1 holds turns.run(extQueued) while posting its own turn card.
    const blockerDispatch = bridge.dispatchInbound({
      app: currentApp,
      bot: bot1,
      event: { ...makeGroupMessage('om_blocker_msg'), threadId: 'omt_shared_q' },
      text: 'blocker',
      role: 'owner',
      isGroup: true,
      mentionedBot: true,
      existingThreadId: 'omt_shared_q',
      existingRootMessageId: 'om_blocker_msg',
      teammateContext: []
    })
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    // Message 2 opens om_preopened_card then queues behind Message 1 in turns.run(extQueued).
    const cancelQueued = bridge.dispatchInbound({
      app: currentApp,
      bot: bot1,
      event: { ...makeGroupMessage('om_cancel_queued'), threadId: 'omt_shared_q' },
      text: '告警：cancel queued',
      role: 'member',
      isGroup: true,
      regexTriggered: true,
      teammateContext: []
    })
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    bot1 = { ...bot1, paused: true }
    releaseBlockerCard({ messageId: 'om_blocker_card', threadId: 'omt_shared_q' })
    await Promise.all([blockerDispatch, cancelQueued])
    expect(queuedOps).toContain('delMsg:om_preopened_card')
    expect(queuedOps).toContain('delReact:om_cancel_queued')
    expect(queuedOps).not.toContain('delMsg:om_blocker_card')
  })
})
