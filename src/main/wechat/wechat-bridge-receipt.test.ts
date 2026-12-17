import { describe, expect, it, vi } from 'vitest'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ConversationWatchListener } from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { Delivery } from '../external-conversations/external-conversation-types'
import { WechatBridge, WECHAT_INBOUND_RECEIPT_TEXT } from './wechat-bridge'
import type { WechatApiClient } from './wechat-api-client'
import type { WechatBotCredential } from './wechat-credential-store'
import type { WechatRoutedMessage } from './wechat-router'
import { WechatStateStore } from './wechat-state-store'

const WECHAT_BOT_ID = 'testbot01'
const OWNER = 'testowner01@im.wechat'
const CREDENTIAL: WechatBotCredential = {
  wechatBotId: WECHAT_BOT_ID,
  token: 'tok',
  botId: 'bot-1',
  ownerUserId: OWNER,
  ownerName: 'Owner Name',
  baseUrl: 'https://ilinkai.weixin.qq.com',
  updatedAt: '2026-12-15T00:00:00.000Z'
}

function fakeClient() {
  const sent: { to: string; text: string; contextToken?: string }[] = []
  const client = {
    sendMessage: vi.fn(async (to: string, text: string, contextToken?: string) => {
      sent.push({ to, text, contextToken })
      return 'wm_ack'
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge only calls sendMessage here.
  return { client: client as unknown as WechatApiClient, sent }
}

function memoryJournal(): ConnectorReplyJournal {
  return {
    read: async () => [],
    readOwed: async () => [],
    fillOutcomes: async () => true,
    sent: async () => {}
  }
}

function setup(send: Delivery = { outcome: 'accepted' }) {
  const { client, sent } = fakeClient()
  const listeners = new Set<ConversationWatchListener>()
  const linked = new Set<string>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge only calls watch, linkedChat, start and send.
  const seam = {
    watch: (_host: unknown, listener: ConversationWatchListener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    linkedChat: (key: { externalId: string }) =>
      linked.has(key.externalId) ? { sessionId: 's1' } : null,
    start: async (_host: unknown, key: { externalId: string }) => {
      linked.add(key.externalId)
      return { initial: send }
    },
    send: async () => send
  } as unknown as ExternalConversationSeam
  const store = new WechatStateStore(':memory:')
  const bridge = new WechatBridge({
    seam: () => seam,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the receipt never reads the host.
    host: () => ({}) as never,
    stateStore: store,
    getClient: () => client,
    listConnectedBotIds: () => [WECHAT_BOT_ID],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge only calls handleMessage here.
    getRouter: () => ({ handleMessage: async () => 'admitted' }) as never,
    replyJournal: memoryJournal
  })
  const bot = makeTestBot({ id: 'bot-1', name: 'Test Bot' })
  const routed = (messageId: string, text: string): WechatRoutedMessage =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dispatch reads only the fields set here.
    ({
      app: CREDENTIAL,
      bot,
      message: {
        wechatBotId: WECHAT_BOT_ID,
        messageId,
        fromUserId: OWNER,
        text,
        contextToken: `ct-${messageId}`
      },
      role: 'owner'
    }) as unknown as WechatRoutedMessage
  const close = () => {
    bridge.stopWatching()
    store.close()
  }
  return { bridge, routed, sent, close }
}

describe('WechatBridge receipt', () => {
  it('sends an immediate receipt when a message is admitted', async () => {
    const { bridge, routed, sent, close } = setup({ outcome: 'accepted' })
    await bridge.dispatchInbound(routed('wm_1', '你好'))
    // The receipt fires without waiting on the turn that answers.
    expect(sent).toHaveLength(1)
    expect(sent[0]).toEqual({
      to: OWNER,
      text: WECHAT_INBOUND_RECEIPT_TEXT,
      contextToken: 'ct-wm_1'
    })
    close()
  })

  it('sends nothing when the admission is refused', async () => {
    const { bridge, routed, sent, close } = setup({
      outcome: 'refused',
      reason: 'unsupported_agent'
    })
    await bridge.dispatchInbound(routed('wm_1', '你好'))
    expect(sent).toHaveLength(0)
    close()
  })

  it('never lets a failed receipt break the dispatch', async () => {
    const { routed, close } = setup({ outcome: 'accepted' })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge only calls sendMessage on the client.
    const failing = {
      sendMessage: vi.fn(async () => {
        throw new Error('offline')
      })
    } as unknown as WechatApiClient
    const seamBridge = new WechatBridge({
      seam: () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge only calls watch, linkedChat, start and send.
        ({
          watch: () => () => {},
          linkedChat: () => null,
          start: async () => ({ initial: { outcome: 'accepted' } }),
          send: async () => ({ outcome: 'accepted' })
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge only calls watch, linkedChat, start and send.
        }) as unknown as ExternalConversationSeam,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the receipt never reads the host.
      host: () => ({}) as never,
      stateStore: new WechatStateStore(':memory:'),
      getClient: () => failing,
      listConnectedBotIds: () => [WECHAT_BOT_ID],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge only calls handleMessage here.
      getRouter: () => ({ handleMessage: async () => 'admitted' }) as never,
      replyJournal: memoryJournal
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(seamBridge.dispatchInbound(routed('wm_1', '你好'))).resolves.toBe('admitted')
    expect(failing.sendMessage).toHaveBeenCalled()
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
    seamBridge.stopWatching()
    close()
  })
})
