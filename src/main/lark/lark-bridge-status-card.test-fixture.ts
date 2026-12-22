import { vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ConversationWatchListener } from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { ConnectorPromptCards } from '../external-conversations/connector-prompt-cards'
import { LarkBridge } from './lark-bridge'
import { LarkApiError } from './lark-http-transport'
import { larkConversationExternalId, larkReplyAccount } from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkPendingPrompt, LarkRoutedMessage, LarkRouter } from './lark-router'
import { LarkStateStore } from './lark-state-store'

export const APP = 'cli_a1b2c3d4e5f60001'

function fakeClient(opts: { failChat?: string } = {}) {
  let n = 0
  const deleted: string[] = []
  const sentTo: string[] = []
  const replies: { messageId: string; replyInThread: boolean }[] = []
  const client = {
    appId: APP,
    uploadImage: vi.fn(async () => ({ imageKey: 'img_test_loading' })),
    addReaction: vi.fn(async () => ({ reactionId: 'r' })),
    deleteReaction: vi.fn(async () => {}),
    sendMessage: vi.fn(async (input: { receiveId: string; content?: unknown }) => {
      if (opts.failChat && input.receiveId === opts.failChat) {
        throw new LarkApiError({
          httpStatus: 400,
          code: 230002,
          apiMessage: 'Bot/User can NOT be out of the chat.',
          path: '/open-apis/im/v1/messages'
        })
      }
      sentTo.push(input.receiveId)
      n += 1
      return { messageId: `om_card_${n}` }
    }),
    replyMessage: vi.fn(async (input: { messageId: string; replyInThread: boolean }) => {
      replies.push({ messageId: input.messageId, replyInThread: input.replyInThread })
      n += 1
      return { messageId: `om_reply_${n}` }
    }),
    deleteMessage: vi.fn(async (id: string) => {
      deleted.push(id)
    }),
    patchCardMessage: vi.fn(async (_messageId: string, _card: unknown) => {}),
    uploadFile: vi.fn(async () => ({ fileKey: 'fk' }))
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double; the bridge only calls the client methods defined here
  return { client: client as unknown as LarkRestClient, deleted, sentTo, replies, raw: client }
}

export function answeredRow(
  index: number,
  chatId: string,
  answerDeliveryId?: string
): JournalConnectorReplyRow {
  const deliveryId = `om_msg_${String(index).padStart(4, '0')}`
  return {
    account: larkReplyAccount(APP),
    deliveryId,
    conversation: { source: 'lark', externalId: larkConversationExternalId(APP, chatId) },
    sessionId: 's1',
    epoch: 'e1',
    messageId: deliveryId,
    queued: false,
    fill: {
      outcome: 'answered',
      prose: `answer ${index}`,
      answerDeliveryId: answerDeliveryId ?? deliveryId,
      filledAt: 1
    }
  }
}

function memoryJournal(owed: JournalConnectorReplyRow[]) {
  const sent = new Set<string>()
  const journal: ConnectorReplyJournal = {
    read: async () => [],
    readOwed: async (_account, after, limit) =>
      owed
        .filter((row) => !sent.has(row.deliveryId))
        .filter((row) => after === null || row.deliveryId > after)
        .slice(0, limit),
    fillOutcomes: async () => true,
    enqueueFilled: async (entry) => {
      if (!owed.some((row) => row.deliveryId === entry.deliveryId)) {
        owed.push({
          account: entry.account,
          deliveryId: entry.deliveryId,
          conversation: entry.conversation,
          sessionId: entry.sessionId,
          epoch: 'e1',
          messageId: entry.deliveryId,
          queued: false,
          fill: {
            outcome: 'answered',
            answerDeliveryId: entry.deliveryId,
            prose: entry.prose,
            filledAt: entry.filledAt
          }
        })
      }
      return true
    },
    sent: async (keys) => {
      keys.forEach((key) => sent.add(key.deliveryId))
    }
  }
  return { journal, sent }
}

export function setup(
  send: { outcome: 'accepted'; inTurn?: boolean },
  handoff = false,
  noJournal = false
) {
  const { client, deleted, raw } = fakeClient()
  const listeners = new Set<ConversationWatchListener>()
  const linked = new Set<string>()
  const cancelSpy = vi.fn(async () => ({ outcome: 'accepted' as const }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double; LarkBridge only calls watch, linkedChat, start, send and cancel
  const seam = {
    answer: async () => ({ outcome: 'accepted' }),
    watch: (_host: unknown, listener: ConversationWatchListener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    linkedChat: (key: { externalId: string }) =>
      linked.has(key.externalId) ? { sessionId: 's1' } : null,
    start: async (_h: unknown, key: { externalId: string }) => {
      linked.add(key.externalId)
      return { initial: { outcome: 'accepted' } }
    },
    send: async () => send,
    cancel: cancelSpy
  } as unknown as ExternalConversationSeam
  const store = new LarkStateStore(':memory:')
  const owed: JournalConnectorReplyRow[] = []
  const { journal, sent } = memoryJournal(owed)
  let nowMs = 1_700_000_000_000
  const promptCards = new ConnectorPromptCards<LarkPendingPrompt>(
    (card) => `${card.appId}:${card.openMessageId}`
  )
  const getClient = vi.fn((): LarkRestClient | null => client)
  const bridge = new LarkBridge({
    seam: () => seam,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these tests never read the host
    host: () => ({}) as never,
    stateStore: store,
    getClient,
    listConnectedAppIds: () => [APP],
    getBotNameForApp: () => 'Scout',
    getRouter: () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge only reads promptCards here
      ({ promptCards }) as unknown as LarkRouter,
    getSingleCardBotId: () => 'bot-1',
    readSingleCardProgress: async (_externalId, _root, follow) => {
      if (!handoff) {
        return []
      }
      if (follow) {
        await follow.update('Waiting', false)
        await follow.update('Completed', true)
        follow.controller.abort('settled')
      }
      return ['Waiting']
    },
    replyJournal: () => (noJournal ? null : journal),
    now: () => nowMs
  })
  const bot = makeTestBot({ id: 'bot-1', name: 'Scout' })
  const routed = (messageId: string): LarkRoutedMessage =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dispatch reads only the fields set here
    ({
      app: { appId: APP },
      bot,
      event: {
        appId: APP,
        messageId,
        chatId: 'oc_dm',
        chatType: 'p2p',
        msgType: 'text',
        content: '',
        senderOpenId: 'ou_owner',
        senderType: 'user',
        mentions: []
      },
      text: messageId,
      role: 'owner',
      isGroup: false,
      teammateContext: []
    }) as unknown as LarkRoutedMessage
  const externalId = larkConversationExternalId(APP, 'oc_dm')
  const startTurn = (at: number, deliveryId?: string) => {
    for (const listener of listeners) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge reads only kind, conversation, at and deliveryId
      listener({
        kind: 'turn-started',
        conversation: { source: 'lark', externalId },
        at,
        ...(deliveryId ? { deliveryId } : {})
      } as never)
    }
  }
  const endTurn = (overrides?: Record<string, unknown>) => {
    for (const listener of listeners) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge reads only kind, conversation and turn-ended fields
      listener({
        kind: 'turn-ended',
        conversation: { source: 'lark', externalId },
        stateOnly: true,
        ...overrides
      } as never)
    }
  }
  const emitActivity = (
    text: string | undefined,
    steps?: { title: string; status: 'pending' | 'in_progress' | 'completed' }[]
  ) => {
    for (const listener of listeners) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge reads only kind, conversation, text and steps
      listener({
        kind: 'activity',
        conversation: { source: 'lark', externalId },
        ...(text !== undefined ? { text } : {}),
        ...(steps !== undefined ? { steps } : {})
      } as never)
    }
  }
  const advanceNow = (ms: number) => {
    nowMs += ms
  }
  const close = () => {
    bridge.stopWatching()
    store.close()
  }
  return {
    promptCards,
    getClient,
    bridge,
    routed,
    owed,
    sent,
    deleted,
    journal,
    externalId,
    cancelSpy,
    startTurn,
    endTurn,
    emitActivity,
    advanceNow,
    close,
    store,
    raw,
    listeners
  }
}
