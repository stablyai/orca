import { afterEach, describe, expect, it } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { makeTestBot } from '../bots/bot.test-fixture'
import { LarkChatModeCache, type LarkChatModeClient } from './lark-chat-mode'
import type { LarkAppCredential } from './lark-credential-store'
import { LarkApiError, type LarkRawRecord } from './lark-http-transport'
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
  return makeTestBot({
    id: 'bot_1',
    name: 'Scout',
    paused: false,
    larkApps: [{ appId: APP_A, region: 'feishu' }],
    members: [
      {
        id: 'oc_grp',
        name: 'Ops',
        source: 'lark',
        workspaceId: APP_A,
        kind: 'group'
      }
    ],
    larkGroupRegexTriggers: [
      { appId: APP_A, chatId: 'oc_grp', chatName: 'Ops', enabled: true, pattern: '^告警' }
    ],
    ...overrides
  })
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

    let resolveOldLookup!: (value: LarkRawRecord) => void
    let rejectOldLookup!: (err: unknown) => void
    let oldLookupCalls = 0
    const client1: LarkChatModeClient = {
      authedGet: () => {
        oldLookupCalls += 1
        return new Promise<LarkRawRecord>((resolve, reject) => {
          resolveOldLookup = resolve
          rejectOldLookup = reject
        })
      }
    }
    let client2Calls = 0
    const client2: LarkChatModeClient = {
      authedGet: async () => {
        client2Calls += 1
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
      sendNotice: async () => true,
      now: () => NOW
    })

    // Connection 1 starts handling om_rebind while its chat-mode lookup hangs.
    expect(stateStore.markMessageSeen(APP_A, 'om_rebind', NOW)).toBe(true)
    const oldHandle = router.handleMessage(makeGroupMessage('om_rebind'))
    await Promise.resolve()
    expect(oldLookupCalls).toBe(1)

    // Teardown + reconnect as installation 2 with client2; successor marks om_rebind seen and handles it.
    router.clearAppMemory(APP_A)
    stateStore.purgeApp(APP_A)
    currentApp = makeApp({ installationId: 'inst_2' })
    activeClient = client2

    expect(stateStore.markMessageSeen(APP_A, 'om_rebind', NOW + 100)).toBe(true)
    await router.handleMessage(makeGroupMessage('om_rebind'))
    expect(routed).toHaveLength(1)
    expect(routed[0]?.app.installationId).toBe('inst_2')
    expect(client2Calls).toBe(1)

    // Old lookup settles late with a transient error: must NOT retry, must NOT wake, and must NOT release inst_2's seen mark.
    rejectOldLookup(make503())
    await oldHandle
    expect(routed).toHaveLength(1)
    expect(oldLookupCalls).toBe(1)
    expect(client2Calls).toBe(1)
    expect(stateStore.markMessageSeen(APP_A, 'om_rebind', NOW + 200)).toBe(false)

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
})
