import { describe, expect, it, vi } from 'vitest'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { LarkAppCredential } from './lark-credential-store'
import {
  clearLarkReview,
  dismissStoredLarkReviews,
  recordLarkReview,
  recordLarkReviewIfAbsent,
  retryStoredLarkReviews
} from './lark-review'
import { LarkStateStore } from './lark-state-store'
import type { LarkRoutedMessage } from './lark-router-types'

const APP_ID = 'cli_a1b2c3d4e5f60001'
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the identity fields the review helper reads
const app = {
  appId: APP_ID,
  appSecret: 'secret-value',
  region: 'feishu',
  botId: 'bot-1'
} as LarkAppCredential
const bot = makeTestBot({ id: 'bot-1', name: 'Scout' })
const routed = (): LarkRoutedMessage => ({
  app,
  bot,
  event: {
    appId: APP_ID,
    messageId: 'om_msg_1',
    chatId: 'oc_dm',
    chatType: 'p2p',
    msgType: 'text',
    content: JSON.stringify({ text: 'hello there' }),
    senderOpenId: 'ou_owner',
    senderType: 'user',
    mentions: []
  },
  text: 'hello there',
  role: 'owner',
  isGroup: false,
  teammateContext: []
})

describe('Lark review entries', () => {
  it('records a review without credentials and can be dismissed or cleared', () => {
    const store = new LarkStateStore(':memory:')
    const message = routed()
    recordLarkReview(store, message, 'retryable', 10)
    const entries = store.listReviews(APP_ID)
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      appId: APP_ID,
      messageId: 'om_msg_1',
      botId: 'bot-1',
      status: 'retryable',
      excerpt: 'hello there'
    })
    expect(entries[0]!.payload).not.toContain('secret-value')
    recordLarkReviewIfAbsent(store, message, 'uncertain', 20)
    expect(store.listReviews(APP_ID)[0]!.status).toBe('retryable')
    clearLarkReview(store, message)
    expect(store.listReviews(APP_ID)).toEqual([])

    recordLarkReview(store, message, 'retryable', 30)
    const uncertain = routed()
    uncertain.event.messageId = 'om_msg_2'
    recordLarkReview(store, uncertain, 'uncertain', 31)
    expect(dismissStoredLarkReviews(store, APP_ID)).toBe(2)
    expect(store.listReviews(APP_ID)).toEqual([])
    store.close()
  })

  it('retries only retryable entries and records a new entry when the retry fails again', async () => {
    const store = new LarkStateStore(':memory:')
    const retryable = routed()
    recordLarkReview(store, retryable, 'retryable', 10)
    const uncertain = routed()
    uncertain.event.messageId = 'om_msg_2'
    recordLarkReview(store, uncertain, 'uncertain', 11)
    const dispatch = vi.fn(async (item: LarkRoutedMessage) => {
      store.removeReview(APP_ID, item.event.messageId)
    })
    await expect(retryStoredLarkReviews(store, app, [bot], dispatch)).resolves.toBe(1)
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ app, bot, text: 'hello there' })
    )
    expect(store.listReviews(APP_ID).map((entry) => [entry.messageId, entry.status])).toEqual([
      ['om_msg_2', 'uncertain']
    ])
    store.close()
  })

  it('keeps a dismissal made while its retry is in flight', async () => {
    const store = new LarkStateStore(':memory:')
    const message = routed()
    recordLarkReview(store, message, 'retryable', 10)
    const dispatch = vi.fn(async (item: LarkRoutedMessage) => {
      dismissStoredLarkReviews(store, APP_ID)
      recordLarkReview(store, item, 'retryable', 12)
    })
    await expect(retryStoredLarkReviews(store, app, [bot], dispatch)).resolves.toBe(0)
    expect(store.listReviews(APP_ID)).toEqual([])
    store.close()
  })

  it('keeps an entry when the retry dispatch does not deliver or record it', async () => {
    const store = new LarkStateStore(':memory:')
    const message = routed()
    recordLarkReview(store, message, 'retryable', 10)
    const dispatch = vi.fn(async () => {})
    await expect(retryStoredLarkReviews(store, app, [bot], dispatch)).resolves.toBe(0)
    expect(store.listReviews(APP_ID).map((entry) => entry.messageId)).toEqual(['om_msg_1'])
    store.close()
  })
})
