import type { LarkRestClient } from './lark-rest-client'
import { sendLarkFiles } from './lark-outbound-files'
import { afterEach, expect, it, vi } from 'vitest'
import {
  buildConnectorAsker,
  replyPreferringThread,
  shouldUseSingleCard
} from './lark-bridge-delivery'
import type { LarkRoutedMessage } from './lark-router-types'
import {
  isSingleCardGroup,
  isSingleCardStatus,
  reserveSingleCardMention
} from './lark-single-card-scope'
import { decodeInboundMessageEvent } from './lark-ws-events'
import { LarkStateStore } from './lark-state-store'
import { larkConversationExternalId } from './lark-message-text'

const appId = 'cli_test'
const chatId = 'oc_group'
afterEach(() => vi.unstubAllEnvs())

it('requires sender evidence only in the configured group', () => {
  vi.stubEnv('ORCA_LARK_SINGLE_CARD_BOT_ID', 'bot')
  vi.stubEnv('ORCA_LARK_SINGLE_CARD_APP_ID', appId)
  vi.stubEnv('ORCA_LARK_SINGLE_CARD_CHAT_ID', 'oc_group')
  vi.stubEnv('ORCA_LARK_SINGLE_CARD_ENABLED', undefined)
  const group = { message: { message_id: 'om_x', chat_id: chatId, chat_type: 'group' } }
  expect(isSingleCardGroup(appId, chatId)).toBe(false)
  expect(decodeInboundMessageEvent(appId, group)?.senderType).toBe('user')
  vi.stubEnv('ORCA_LARK_SINGLE_CARD_ENABLED', '1')
  expect(decodeInboundMessageEvent(appId, group)?.senderType).toBe('')
  expect(decodeInboundMessageEvent('cli_other', group)?.senderType).toBe('user')
  expect(
    decodeInboundMessageEvent(appId, { message: { ...group.message, chat_id: 'oc_other' } })
      ?.senderType
  ).toBe('user')
  expect(
    decodeInboundMessageEvent(appId, { message: { ...group.message, chat_type: 'p2p' } })
      ?.senderType
  ).toBe('user')
})

it('revalidates persisted cards against the current binding and opt-in', () => {
  vi.stubEnv('ORCA_LARK_SINGLE_CARD_BOT_ID', 'bot')
  vi.stubEnv('ORCA_LARK_SINGLE_CARD_APP_ID', appId)
  vi.stubEnv('ORCA_LARK_SINGLE_CARD_CHAT_ID', 'oc_group')
  vi.stubEnv('ORCA_LARK_SINGLE_CARD_ENABLED', '1')
  const store = new LarkStateStore(':memory:')
  try {
    const card = {
      appId,
      externalId: larkConversationExternalId(appId, 'omt_a'),
      messageId: 'om_x',
      createdAt: 1,
      deliveryIds: ['om_in'],
      singleCard: true
    }
    expect(isSingleCardStatus(store, card)).toBe(false)
    const thread = { appId, threadId: 'omt_a', rootMessageId: 'om_root', botId: 'bot', now: 1 }
    store.upsertThread({ ...thread, chatId: 'oc_other' })
    expect(isSingleCardStatus(store, card)).toBe(false)
    store.upsertThread({ ...thread, chatId })
    expect(isSingleCardStatus(store, card)).toBe(true)
    vi.stubEnv('ORCA_LARK_SINGLE_CARD_ENABLED', '0')
    expect(isSingleCardStatus(store, card)).toBe(false)
  } finally {
    store.close()
  }
})

it('matches only the selected app, bot and mentioned group', () => {
  vi.stubEnv('ORCA_LARK_SINGLE_CARD_BOT_ID', 'bot')
  vi.stubEnv('ORCA_LARK_SINGLE_CARD_APP_ID', appId)
  vi.stubEnv('ORCA_LARK_SINGLE_CARD_CHAT_ID', 'oc_group')
  vi.stubEnv('ORCA_LARK_SINGLE_CARD_ENABLED', undefined)
  const mentions: LarkRoutedMessage['event']['mentions'] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only routing and asker fields are needed here.
  const routed = {
    app: { appId },
    bot: { id: 'bot' },
    event: { appId, chatId, senderOpenId: 'ou_test', mentions },
    isGroup: true,
    mentionedBot: true,
    text: 'What does that mean?',
    role: 'member',
    teammateContext: [{ userId: 'ou_test', text: 'context' }]
  } as LarkRoutedMessage
  expect(shouldUseSingleCard(routed)).toBe(false)
  vi.stubEnv('ORCA_LARK_SINGLE_CARD_ENABLED', '1')
  expect(shouldUseSingleCard(routed)).toBe(true)
  const asker = buildConnectorAsker(routed, { note: 'Quoted context' })
  expect(asker.note).toContain('Quoted context\n[Orca: This message directly mentioned you')
  expect(asker.text).toBe('What does that mean?')
  expect(buildConnectorAsker({ ...routed, mentionedBot: false, text: '@bot' }).note).toBeUndefined()
  expect(buildConnectorAsker({ ...routed, isGroup: false }).note).toBeUndefined()
  expect(shouldUseSingleCard({ ...routed, isGroup: false })).toBe(false)
  expect(shouldUseSingleCard({ ...routed, mentionedBot: false })).toBe(false)
  expect(shouldUseSingleCard({ ...routed, bot: { ...routed.bot, id: 'other' } })).toBe(false)
  expect(shouldUseSingleCard({ ...routed, app: { ...routed.app, appId: 'cli_other' } })).toBe(false)
  expect(shouldUseSingleCard({ ...routed, event: { ...routed.event, chatId: 'oc_other' } })).toBe(
    false
  )
})

it('refuses separate file messages before upload and never retries outside the thread', async () => {
  vi.stubEnv('ORCA_LARK_SINGLE_CARD_BOT_ID', 'bot')
  vi.stubEnv('ORCA_LARK_SINGLE_CARD_APP_ID', appId)
  vi.stubEnv('ORCA_LARK_SINGLE_CARD_CHAT_ID', chatId)
  vi.stubEnv('ORCA_LARK_SINGLE_CARD_ENABLED', '1')
  const store = new LarkStateStore(':memory:')
  const reply = vi.fn().mockRejectedValue(new Error('thread unavailable'))
  const drainReplies = vi.fn()
  try {
    store.upsertThread({
      appId,
      chatId,
      threadId: 'omt_a',
      rootMessageId: 'om_root',
      botId: 'bot',
      now: 1
    })
    store.upsertPendingStatusCard({
      appId,
      externalId: larkConversationExternalId(appId, 'omt_a'),
      messageId: 'om_x',
      deliveryIds: ['om_in'],
      createdAt: 1,
      singleCard: true
    })
    await expect(
      sendLarkFiles({
        stateStore: store,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Group attachment rejection occurs before any client method is called.
        getClient: () => ({}) as LarkRestClient,
        getBotNameForApp: () => 'Scout',
        replyInThreadDisabled: new Set(),
        drainReplies,
        externalId: larkConversationExternalId(appId, 'omt_a'),
        replyId: 'reply',
        files: []
      })
    ).resolves.toEqual({ sent: 0, failed: 'rejected' })
    expect(drainReplies).not.toHaveBeenCalled()
    await expect(replyPreferringThread(reply, new Set(), appId, chatId, true)).rejects.toThrow(
      'thread unavailable'
    )
    expect(reply.mock.calls).toEqual([[true]])
  } finally {
    store.close()
  }
})

it('releases a failed reservation before retrying the same mention', async () => {
  const store = new LarkStateStore(':memory:')
  try {
    const card = {
      appId,
      externalId: larkConversationExternalId(appId, 'omt_a'),
      messageId: 'om_x',
      deliveryIds: ['om_in'],
      createdAt: 1,
      singleCard: true,
      singleCardAsker: 'ou_first'
    }
    store.upsertPendingStatusCard(card)
    vi.spyOn(store, 'flush').mockRejectedValueOnce(new Error('write failed'))
    await expect(reserveSingleCardMention(store, card)).rejects.toThrow('write failed')
    expect(store.getPendingStatusCard(appId, card.messageId)?.singleCardNotified).toBeUndefined()
    expect(await reserveSingleCardMention(store, card)).toHaveLength(1)
    expect(await reserveSingleCardMention(store, card)).toEqual([])
  } finally {
    store.close()
  }
})
