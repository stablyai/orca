// A paused bot's notice through the real Telegram and Feishu routers: only to people who may ask,
// at most hourly per person per chat, and only for messages that would have reached the bot.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { makeTestBot } from '../bots/bot.test-fixture'
import { LarkRouter } from '../lark/lark-router'
import { LarkStateStore } from '../lark/lark-state-store'
import type { TelegramMessage } from '../telegram/telegram-api-types'
import { TelegramRecentContext } from '../telegram/telegram-recent-context'
import { TelegramRouter } from '../telegram/telegram-router'
import { TelegramStateStore } from '../telegram/telegram-state-store'

const HOUR = 3_600_000
const TG_BOT = '100001001'
const OWNER = 500001
const MEMBER = 600001
const STRANGER = 700001
const GROUP = -100500
const APP = 'cli_a1b2c3d4e5f60001'
const OWNER_LINE = 'Scout is paused. Turn it back on in Orca.'
const MEMBER_LINE = 'Scout is paused. Ask the bot’s owner to turn it back on.'

it('Telegram: a paused bot tells only askers, hourly per person per chat, for messages it would take', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'paused-notice-'))
  try {
    const bot = makeTestBot({
      id: 'bot-scout',
      name: 'Scout',
      paused: true,
      members: [{ id: String(MEMBER), name: 'Dan', source: 'telegram', workspaceId: TG_BOT }]
    })
    const stateStore = new TelegramStateStore(join(dir, 'state.json'))
    let now = 1_700_000_000_000
    const router = new TelegramRouter({
      stateStore,
      recentContext: new TelegramRecentContext(),
      getBot: () => bot,
      now: () => now
    })
    const cred = {
      telegramBotId: TG_BOT,
      botToken: `${TG_BOT}:TEST_ONLY_${'a'.repeat(24)}`,
      botUsername: 'scout_test_bot',
      botName: 'Scout',
      botId: 'bot-scout',
      ownerUserId: String(OWNER),
      updatedAt: '2026-12-09T00:00:00.000Z'
    }
    let id = 0
    const send = async (from: number, chat: Partial<TelegramMessage> & { chatId: number }) => {
      id += 1
      const { chatId, ...rest } = chat
      const decision = await router.routeUpdate(cred, {
        update_id: id,
        message: {
          message_id: id,
          chat: { id: chatId, type: chatId > 0 ? 'private' : 'supergroup', is_forum: true },
          from: { id: from, is_bot: false, first_name: `u${from}` },
          date: Math.floor(now / 1000),
          text: 'hi',
          ...rest
        }
      })
      return decision.kind === 'notice' ? decision.text : decision.kind
    }
    const mention = { text: '@scout_test_bot run it' }

    expect(await send(OWNER, { chatId: OWNER })).toBe(OWNER_LINE)
    expect(await send(OWNER, { chatId: OWNER })).toBe('ignore')
    expect(await send(MEMBER, { chatId: GROUP, ...mention })).toBe(MEMBER_LINE)
    expect(await send(MEMBER, { chatId: GROUP, ...mention })).toBe('ignore')
    expect(await send(STRANGER, { chatId: GROUP, ...mention })).toBe('ignore')
    expect(await send(STRANGER, { chatId: STRANGER })).toBe('ignore')
    // The owner's group chat is its own chat: one notice there too.
    expect(await send(OWNER, { chatId: GROUP, ...mention })).toBe(OWNER_LINE)

    // A topic bound to the bot: a member talking to someone else there gets nothing.
    await stateStore.bindThread(TG_BOT, {
      conversationId: `telegram:${TG_BOT}:${GROUP}:topic:7`,
      botId: 'bot-scout',
      chatId: GROUP,
      kind: 'topic',
      threadId: 7,
      messageIds: [1],
      updatedAt: now
    })
    now += HOUR
    const topic = { message_thread_id: 7, is_topic_message: true }
    expect(await send(MEMBER, { chatId: GROUP, ...topic, text: '@someone_else lunch?' })).toBe(
      'ignore'
    )
    expect(await send(MEMBER, { chatId: GROUP, ...topic, text: 'status?' })).toBe(MEMBER_LINE)
    expect(await send(OWNER, { chatId: OWNER })).toBe(OWNER_LINE)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('Feishu: a paused bot tells only askers, hourly per person per chat, and delivers nothing', async () => {
  const store = new LarkStateStore(':memory:')
  try {
    const bot = makeTestBot({
      id: 'bot-scout',
      name: 'Scout',
      paused: true,
      members: [{ id: 'ou_member', name: 'Sam', source: 'lark', workspaceId: APP }]
    })
    const notices: string[] = []
    const routed: unknown[] = []
    let now = 1_700_000_000_000
    const router = new LarkRouter({
      stateStore: store,
      getApp: () => ({
        appId: APP,
        appSecret: 'sec_test',
        region: 'feishu',
        botId: 'bot-scout',
        ownerOpenId: 'ou_owner',
        botOpenId: 'ou_bot',
        botName: 'Scout',
        updatedAt: '2026-01-01T00:00:00.000Z'
      }),
      getBot: () => bot,
      onAuthorizedMessage: async (msg) => void routed.push(msg),
      sendNotice: async (_app, event, text) => void notices.push(`${event.senderOpenId}: ${text}`),
      now: () => now
    })
    let id = 0
    const send = (sender: string, chatId = `oc_dm_${sender}`) =>
      router.handleMessage({
        appId: APP,
        messageId: `om_${(id += 1)}`,
        chatId,
        chatType: 'p2p',
        msgType: 'text',
        content: JSON.stringify({ text: 'hi' }),
        senderOpenId: sender,
        senderType: 'user',
        mentions: []
      })

    await send('ou_owner')
    await send('ou_owner')
    await send('ou_member')
    await send('ou_member')
    await send('ou_stranger')
    now += HOUR
    await send('ou_member')

    expect(notices).toEqual([
      `ou_owner: ${OWNER_LINE}`,
      `ou_member: ${MEMBER_LINE}`,
      `ou_member: ${MEMBER_LINE}`
    ])
    expect(routed).toEqual([])
  } finally {
    store.close()
  }
})
