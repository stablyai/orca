import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { ConnectorAckReactions } from '../external-conversations/connector-ack-reactions'
import { trackLarkPickupAck } from './lark-ack-reaction'
import { LarkBridge } from './lark-bridge'
import { LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage, LarkRouter } from './lark-router'
import type { LarkStateStore } from './lark-state-store'

const APP_ID = 'cli_c1d2e3f4a5b60001'

describe('trackLarkPickupAck cancellation and disconnect guards', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('aborts an in-flight fallback reply on ack clear and never retries rate-limited fallbacks', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    let replyCalls = 0
    let replySignal: AbortSignal | undefined
    const replyStarted = Promise.withResolvers<void>()
    const client = new LarkRestClient({
      appId: APP_ID,
      appSecret: 'sec',
      region: 'lark',
      sleep: async () => undefined,
      fetchImpl: async (input, init) => {
        const url = String(input)
        if (url.includes('/tenant_access_token/')) {
          return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tok', expire: 7200 }))
        }
        if (url.includes('/reactions')) {
          return new Response(JSON.stringify({ code: 231001, msg: 'reaction failed' }), {
            status: 400
          })
        }
        replyCalls += 1
        replySignal = init?.signal ?? undefined
        if (replyCalls === 1) {
          replyStarted.resolve()
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
              once: true
            })
          })
        }
        return new Response(JSON.stringify({ code: 99991400, msg: 'rate limited' }), {
          status: 429
        })
      }
    })
    const ackReactions = new ConnectorAckReactions<string>(async () => undefined)

    trackLarkPickupAck(ackReactions, client, APP_ID, 'om_abort')
    await replyStarted.promise
    expect(replySignal?.aborted).toBe(false)
    await ackReactions.clear(APP_ID, ['om_abort'])
    expect(replySignal?.aborted).toBe(true)

    trackLarkPickupAck(ackReactions, client, APP_ID, 'om_429')
    await vi.waitFor(() => expect(replyCalls).toBe(2))
    await ackReactions.clear(APP_ID, ['om_429'])
    expect(replyCalls).toBe(2)
  })

  it('aborts fallback tenant-token wait on ack clear without canceling the shared refresh', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    let nowMs = 0
    let tokenCalls = 0
    let replyCalls = 0
    const refreshStarted = Promise.withResolvers<void>()
    const refreshRelease = Promise.withResolvers<Response>()
    const client = new LarkRestClient({
      appId: APP_ID,
      appSecret: 'sec',
      region: 'lark',
      now: () => nowMs,
      fetchImpl: async (input) => {
        const url = String(input)
        if (url.includes('/tenant_access_token/')) {
          tokenCalls += 1
          if (tokenCalls === 1) {
            return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tok1', expire: 1 }))
          }
          refreshStarted.resolve()
          return refreshRelease.promise
        }
        if (url.includes('/reactions')) {
          nowMs += 10_000
          return new Response(JSON.stringify({ code: 231001, msg: 'reaction failed' }), {
            status: 400
          })
        }
        replyCalls += 1
        return new Response(JSON.stringify({ code: 0, data: { message_id: 'om_reply' } }))
      }
    })
    const ackReactions = new ConnectorAckReactions<string>(async () => undefined)

    trackLarkPickupAck(ackReactions, client, APP_ID, 'om_token_abort')
    await refreshStarted.promise
    const sharedRefresh = client.getTenantAccessToken()

    await ackReactions.clear(APP_ID, ['om_token_abort'])
    expect(replyCalls).toBe(0)

    refreshRelease.resolve(
      new Response(JSON.stringify({ code: 0, tenant_access_token: 'tok2', expire: 7200 }))
    )
    await expect(sharedRefresh).resolves.toBe('tok2')
    expect(replyCalls).toBe(0)
  })

  it('skips ack registration and fallback if the app disconnects during inbound preparation', async () => {
    let reactionCalls = 0
    let replyCalls = 0
    let activeClient: LarkRestClient | null = null
    let bridge!: LarkBridge
    const client = new LarkRestClient({
      appId: APP_ID,
      appSecret: 'sec',
      region: 'lark',
      fetchImpl: async (input) => {
        const url = String(input)
        if (url.includes('/tenant_access_token/')) {
          return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tok', expire: 7200 }))
        }
        if (url.includes('/messages/om_parent')) {
          activeClient = null
          bridge.clearApp(APP_ID)
          return new Response(
            JSON.stringify({
              code: 0,
              data: {
                items: [
                  {
                    message_id: 'om_parent',
                    msg_type: 'text',
                    body: { content: JSON.stringify({ text: 'quoted' }) }
                  }
                ]
              }
            })
          )
        }
        if (url.includes('/reactions')) {
          reactionCalls += 1
          return new Response(JSON.stringify({ code: 231001, msg: 'reaction failed' }), {
            status: 400
          })
        }
        replyCalls += 1
        return new Response(JSON.stringify({ code: 0, data: { message_id: 'om_reply' } }))
      }
    })
    activeClient = client

    bridge = new LarkBridge({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double only needs non-null seam/host/store/router for pre-ack dispatch.
      seam: () => ({ watch: () => () => {} }) as unknown as ExternalConversationSeam,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double only needs empty host object for prepareLarkDispatchInput.
      host: () => ({}) as unknown as ExternalConversationHost,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only listSeenPeople is read during quoted-parent preparation before returning.
      stateStore: { listSeenPeople: () => [] } as unknown as LarkStateStore,
      getClient: (id) => (id === APP_ID ? activeClient : null),
      listConnectedAppIds: () => (activeClient ? [APP_ID] : []),
      getBotNameForApp: () => 'Scout',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test returns before router is touched.
      getRouter: () => ({}) as unknown as LarkRouter
    })

    const routed: LarkRoutedMessage = {
      app: {
        appId: APP_ID,
        appSecret: 'sec',
        region: 'lark',
        botId: 'bot-1',
        botName: 'Scout',
        botOpenId: 'ou_bot',
        updatedAt: '2026-01-01T00:00:00Z'
      },
      bot: makeTestBot({ id: 'bot-1', name: 'Scout' }),
      event: {
        appId: APP_ID,
        eventId: 'ev_1',
        messageId: 'om_disconnected',
        chatId: 'oc_1',
        chatType: 'p2p',
        msgType: 'text',
        content: JSON.stringify({ text: 'hello' }),
        parentId: 'om_parent',
        senderOpenId: 'ou_1',
        senderType: 'user',
        mentions: []
      },
      text: 'hello',
      role: 'owner',
      isGroup: false,
      teammateContext: []
    }

    await bridge.dispatchInbound(routed)
    expect(reactionCalls).toBe(0)
    expect(replyCalls).toBe(0)
  })
})
