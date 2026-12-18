// Regression tests for preserving pending merge_forward retries when newer text messages fill the topic history window.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { LarkBridge } from './lark-bridge'
import { LarkRestClient } from './lark-rest-client'
import type { LarkRouter, LarkRoutedMessage } from './lark-router'
import { LarkStateStore } from './lark-state-store'
import { clearLarkTopicState } from './lark-topic-turn'

const APP_SCOUT = 'cli_f4a9b2c1d8e70009'

function makeRouted(
  bot: ReturnType<typeof makeTestBot>,
  overrides: Partial<Omit<LarkRoutedMessage, 'event'>> & {
    event?: Partial<LarkRoutedMessage['event']>
  } = {}
): LarkRoutedMessage {
  const { event: eventOverrides, ...rest } = overrides
  return {
    app: {
      appId: APP_SCOUT,
      botId: bot.id,
      appSecret: 'sec',
      region: 'feishu',
      botOpenId: 'ou_bot_scout',
      ownerOpenId: 'ou_owner_lin',
      ownerName: 'Lin',
      installationId: 'inst_window_1',
      updatedAt: '2026-12-18T00:00:00.000Z'
    },
    bot,
    role: 'owner',
    senderName: 'Lin',
    isGroup: true,
    mentionedBot: true,
    text: 'please review',
    teammateContext: [],
    ...rest,
    event: {
      appId: APP_SCOUT,
      messageId: 'om_msg_1',
      chatId: 'oc_group_1',
      chatType: 'group',
      msgType: 'text',
      content: JSON.stringify({ text: 'please review' }),
      senderOpenId: 'ou_owner_lin',
      senderType: 'user',
      createTime: '1700000010000',
      mentions: [{ key: '@_user_1', openId: 'ou_bot_scout', name: 'Scout' }],
      ...eventOverrides
    }
  }
}

describe('Lark merge_forward topic history window reservation', () => {
  beforeEach(() => {
    clearLarkTopicState()
  })

  afterEach(() => {
    clearLarkTopicState()
    vi.restoreAllMocks()
  })

  it('reserves history slots for pending forwards when 20+ newer text messages fill the window while keeping render and lookup caps', async () => {
    const bot = makeTestBot({ id: 'bot-scout', name: 'Scout' })
    const stateStore = new LarkStateStore(':memory:')
    stateStore.upsertThread({
      appId: APP_SCOUT,
      threadId: 'omt_text_flood',
      rootMessageId: 'om_root_flood',
      chatId: 'oc_group_1',
      botId: bot.id,
      now: 1_700_000_000_000
    })
    stateStore.recordThreadHandled(APP_SCOUT, 'omt_text_flood', '1700000000000', 1_700_000_000_000)

    let failForwards = true
    const threadItems: Record<string, unknown>[] = [
      {
        message_id: 'om_f_flood_1',
        msg_type: 'merge_forward',
        create_time: '1700000001000',
        sender: { id: 'ou_owner_lin', sender_type: 'user' },
        body: { content: 'Merged and Forwarded Message' }
      }
    ]
    const getCalls: string[] = []
    const client = new LarkRestClient({
      appId: APP_SCOUT,
      appSecret: 'sec',
      region: 'feishu',
      fetchImpl: async (input) => {
        const url = String(input)
        if (url.endsWith('/open-apis/auth/v3/tenant_access_token/internal')) {
          return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tok', expire: 7200 }))
        }
        if (url.includes('/reactions')) {
          return new Response(JSON.stringify({ code: 0, data: { reaction_id: 'rx_1' } }))
        }
        if (url.includes('/reply')) {
          return new Response(
            JSON.stringify({
              code: 0,
              data: { message_id: 'om_card_flood', thread_id: 'omt_text_flood' }
            })
          )
        }
        if (url.includes('/open-apis/im/v1/messages?')) {
          return new Response(
            JSON.stringify({
              code: 0,
              data: { items: threadItems.toReversed(), has_more: false }
            })
          )
        }
        const m = /\/open-apis\/im\/v1\/messages\/([^/?]+)/.exec(url)
        if (m) {
          const id = decodeURIComponent(m[1]!)
          getCalls.push(id)
          if (failForwards) {
            return new Response(JSON.stringify({ code: 99991400, msg: 'temporary overload' }), {
              status: 503
            })
          }
          return new Response(
            JSON.stringify({
              code: 0,
              data: {
                items: [
                  { message_id: id, msg_type: 'merge_forward', body: { content: 'Merged' } },
                  {
                    message_id: `${id}_child`,
                    upper_message_id: id,
                    msg_type: 'text',
                    create_time: '1700000000500',
                    sender: { id: 'ou_owner_lin', sender_type: 'user' },
                    body: { content: JSON.stringify({ text: `expanded:${id}` }) }
                  }
                ]
              }
            })
          )
        }
        return new Response(JSON.stringify({ code: 0, data: {} }))
      }
    })

    const contexts: (ConnectorAsker['context'] | undefined)[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test seam captures accepted topic context.
    const seam = {
      watch: () => () => {},
      linkedChat: () => ({ sessionId: 'sess_flood', bot: { kind: 'bot', botId: bot.id } }),
      start: async (_h: unknown, key: unknown, _id: string, input: { asker?: ConnectorAsker }) => {
        contexts.push(input.asker?.context)
        return { conversation: key, initial: { outcome: 'accepted' as const } }
      },
      send: async (_h: unknown, _key: unknown, _id: string, msg: { asker?: ConnectorAsker }) => {
        contexts.push(msg.asker?.context)
        return { outcome: 'accepted' as const }
      }
    } as unknown as ExternalConversationSeam

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal router stub for bridge unit test.
    const router = {} as LarkRouter
    const bridge = new LarkBridge({
      seam: () => seam,
      host: () => ({}),
      stateStore,
      getClient: () => client,
      listConnectedAppIds: () => [APP_SCOUT],
      getBotNameForApp: () => 'Scout',
      getRouter: () => router
    })

    try {
      // Turn 1: forward lookup fails transiently -> watermark remains at 1700000000000.
      await bridge.dispatchInbound(
        makeRouted(bot, {
          existingThreadId: 'omt_text_flood',
          existingRootMessageId: 'om_root_flood',
          event: {
            messageId: 'om_flood_ask_1',
            threadId: 'omt_text_flood',
            createTime: '1700000002000'
          }
        })
      )
      expect(
        stateStore.findThread(APP_SCOUT, { threadId: 'omt_text_flood' })?.lastHandledCreateTime
      ).toBe('1700000000000')

      // 25 newer text messages arrive (still inside the 50-message fetched page) and forward recovers.
      failForwards = false
      for (let i = 1; i <= 25; i += 1) {
        threadItems.push({
          message_id: `om_flood_txt_${i}`,
          msg_type: 'text',
          create_time: String(1700000003000 + i * 1000),
          sender: { id: 'ou_owner_lin', sender_type: 'user' },
          body: { content: JSON.stringify({ text: `chatter ${i}` }) }
        })
      }

      // Turn 2: pending forward remains in the 20-message render window, expands, and advances watermark.
      getCalls.length = 0
      await bridge.dispatchInbound(
        makeRouted(bot, {
          existingThreadId: 'omt_text_flood',
          existingRootMessageId: 'om_root_flood',
          event: {
            messageId: 'om_flood_ask_2',
            threadId: 'omt_text_flood',
            createTime: '1700000040000'
          }
        })
      )
      expect(getCalls).toEqual(['om_f_flood_1'])
      const ctx = contexts.at(-1) ?? []
      expect(ctx[0]).toEqual({ kind: 'more' })
      expect(ctx).toHaveLength(21)
      const texts = ctx.flatMap((item) => ('text' in item ? [item.text] : []))
      expect(texts[0]).toContain('expanded:om_f_flood_1')
      expect(texts.at(-1)).toBe('chatter 25')
      expect(
        stateStore.findThread(APP_SCOUT, { threadId: 'omt_text_flood' })?.lastHandledCreateTime
      ).toBe('1700000040000')

      // 4 pending forwards + 20 newer texts honor lookup cap (3) and render cap (20) across turns.
      stateStore.upsertThread({
        appId: APP_SCOUT,
        threadId: 'omt_text_flood_4',
        rootMessageId: 'om_root_flood_4',
        chatId: 'oc_group_1',
        botId: bot.id,
        now: 1_700_000_000_000
      })
      stateStore.recordThreadHandled(
        APP_SCOUT,
        'omt_text_flood_4',
        '1700000000000',
        1_700_000_000_000
      )
      failForwards = true
      threadItems.length = 0
      threadItems.push({
        message_id: 'om_f4_1',
        msg_type: 'merge_forward',
        create_time: '1700000002000',
        sender: { id: 'ou_owner_lin', sender_type: 'user' },
        body: { content: 'Merged and Forwarded Message' }
      })
      await bridge.dispatchInbound(
        makeRouted(bot, {
          existingThreadId: 'omt_text_flood_4',
          existingRootMessageId: 'om_root_flood_4',
          event: {
            messageId: 'om_f4_ask_1',
            threadId: 'omt_text_flood_4',
            createTime: '1700000002500'
          }
        })
      )
      for (let i = 2; i <= 4; i += 1) {
        threadItems.push({
          message_id: `om_f4_${i}`,
          msg_type: 'merge_forward',
          create_time: String(1700000001000 + i * 1000),
          sender: { id: 'ou_owner_lin', sender_type: 'user' },
          body: { content: 'Merged and Forwarded Message' }
        })
      }
      await bridge.dispatchInbound(
        makeRouted(bot, {
          existingThreadId: 'omt_text_flood_4',
          existingRootMessageId: 'om_root_flood_4',
          event: {
            messageId: 'om_f4_ask_1b',
            threadId: 'omt_text_flood_4',
            createTime: '1700000006000'
          }
        })
      )
      failForwards = false
      for (let i = 1; i <= 20; i += 1) {
        threadItems.push({
          message_id: `om_f4_txt_${i}`,
          msg_type: 'text',
          create_time: String(1700000007000 + i * 1000),
          sender: { id: 'ou_owner_lin', sender_type: 'user' },
          body: { content: JSON.stringify({ text: `flood4 ${i}` }) }
        })
      }
      getCalls.length = 0
      await bridge.dispatchInbound(
        makeRouted(bot, {
          existingThreadId: 'omt_text_flood_4',
          existingRootMessageId: 'om_root_flood_4',
          event: {
            messageId: 'om_f4_ask_2',
            threadId: 'omt_text_flood_4',
            createTime: '1700000040000'
          }
        })
      )
      expect(getCalls).toEqual(['om_f4_1', 'om_f4_2', 'om_f4_3'])
      expect(contexts.at(-1)).toHaveLength(21)
      expect(
        stateStore.findThread(APP_SCOUT, { threadId: 'omt_text_flood_4' })?.lastHandledCreateTime
      ).toBe('1700000000000')

      getCalls.length = 0
      await bridge.dispatchInbound(
        makeRouted(bot, {
          existingThreadId: 'omt_text_flood_4',
          existingRootMessageId: 'om_root_flood_4',
          event: {
            messageId: 'om_f4_ask_3',
            threadId: 'omt_text_flood_4',
            createTime: '1700000050000'
          }
        })
      )
      expect(getCalls).toEqual(['om_f4_4'])
      expect(
        stateStore.findThread(APP_SCOUT, { threadId: 'omt_text_flood_4' })?.lastHandledCreateTime
      ).toBe('1700000050000')
    } finally {
      bridge.stopWatching()
      stateStore.close()
    }
  })
})
