import { describe, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ConversationWatchListener } from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { LarkBridge } from './lark-bridge'
import type { ActiveLarkTurnUi } from './lark-bridge-delivery'
import { recallAnsweredTurnCards } from './lark-status-cards'
import { LarkApiError } from './lark-http-transport'
import { larkConversationExternalId } from './lark-message-text'
import { larkReplyAccount } from './lark-reply-drainer'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage, LarkRouter } from './lark-router'
import { LarkStateStore } from './lark-state-store'

const APP = 'cli_a1b2c3d4e5f60001'

function fakeClient(opts: { failChat?: string } = {}) {
  let n = 0
  const deleted: string[] = []
  const sentTo: string[] = []
  const replies: { messageId: string; replyInThread: boolean }[] = []
  const client = {
    addReaction: vi.fn(async () => ({ reactionId: 'r' })),
    sendMessage: vi.fn(async (input: { receiveId: string }) => {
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
    patchCardMessage: vi.fn(async () => {}),
    uploadFile: vi.fn(async () => ({ fileKey: 'fk' }))
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double; the bridge only calls the client methods defined here
  return { client: client as unknown as LarkRestClient, deleted, sentTo, replies, raw: client }
}

function answeredRow(index: number, chatId: string): JournalConnectorReplyRow {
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
      answerDeliveryId: deliveryId,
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
    sent: async (keys) => {
      keys.forEach((key) => sent.add(key.deliveryId))
    }
  }
  return { journal, sent }
}

function setup(send: { outcome: 'accepted'; inTurn?: boolean }) {
  const { client, deleted, raw } = fakeClient()
  const listeners = new Set<ConversationWatchListener>()
  const linked = new Set<string>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double; LarkBridge only calls watch, linkedChat, start and send
  const seam = {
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
    send: async () => send
  } as unknown as ExternalConversationSeam
  const store = new LarkStateStore(':memory:')
  const owed: JournalConnectorReplyRow[] = []
  const { journal, sent } = memoryJournal(owed)
  const bridge = new LarkBridge({
    seam: () => seam,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these tests never read the host
    host: () => ({}) as never,
    stateStore: store,
    getClient: () => client,
    listConnectedAppIds: () => [APP],
    getBotNameForApp: () => 'Scout',
    getOwnerOpenId: () => 'ou_owner',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge only calls registerPendingPrompt here
    getRouter: () => ({ registerPendingPrompt: () => {} }) as unknown as LarkRouter,
    replyJournal: () => journal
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
  const endTurn = () => {
    for (const listener of listeners) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge reads only kind, conversation and stateOnly
      listener({
        kind: 'turn-ended',
        conversation: { source: 'lark', externalId },
        stateOnly: true
      } as never)
    }
  }
  const close = () => {
    bridge.stopWatching()
    store.close()
  }
  return { bridge, routed, owed, sent, deleted, endTurn, close, store, raw }
}

describe('LarkBridge status card recall', () => {
  it("does not recall the next queued turn's live status card when the previous turn's answer drains", async () => {
    const { bridge, routed, owed, sent, deleted, endTurn, close } = setup({ outcome: 'accepted' })
    await bridge.dispatchInbound(routed('om_msg_0001')) // turn 1, status card om_card_1
    await bridge.dispatchInbound(routed('om_msg_0002')) // turn 2 queued, status card om_card_2
    expect(deleted).toEqual(['om_card_1']) // turn 1's card is recalled when turn 2 posts its own

    // Turn 1 ends state-only (its answer goes through the outbox), then its answer drains.
    endTurn()
    owed.push(answeredRow(1, 'oc_dm'))
    await bridge.drainReplies(APP)
    expect(sent.has('om_msg_0001')).toBe(true)

    // Turn 2 is still running: its "Thinking…" card with the Stop button must stay.
    expect(deleted).not.toContain('om_card_2')
    close()
  })

  it("recalls a running turn's own card when its answer drains before the turn ends", async () => {
    const { bridge, routed, owed, deleted, close } = setup({ outcome: 'accepted' })
    await bridge.dispatchInbound(routed('om_msg_0001')) // status card om_card_1

    owed.push(answeredRow(1, 'oc_dm'))
    await bridge.drainReplies(APP)

    expect(deleted).toEqual(['om_card_1'])
    close()
  })

  it('keeps a failed recall pending after the answer is sent until a later sweep succeeds', async () => {
    const { bridge, routed, owed, sent, deleted, store, raw, close } = setup({
      outcome: 'accepted'
    })
    await bridge.dispatchInbound(routed('om_msg_0001'))
    owed.push(answeredRow(1, 'oc_dm'))
    const unavailable = vi.spyOn(raw, 'deleteMessage').mockRejectedValue(new Error('offline'))
    await bridge.drainReplies(APP)

    expect(sent.has('om_msg_0001')).toBe(true)
    expect(store.listPendingStatusCards(APP).map((card) => card.messageId)).toEqual(['om_card_1'])

    unavailable.mockRestore()
    await bridge.drainReplies(APP)
    expect(deleted).toEqual(['om_card_1'])
    expect(store.listPendingStatusCards(APP)).toEqual([])
    close()
  })

  it("recalls the running turn's card when a message merged into it is answered", async () => {
    const { bridge, routed, owed, deleted, close } = setup({ outcome: 'accepted', inTurn: true })
    await bridge.dispatchInbound(routed('om_msg_0001')) // turn 1, status card om_card_1
    await bridge.dispatchInbound(routed('om_msg_0002')) // merged into turn 1; om_card_2 moves to it
    expect(deleted).toEqual(['om_card_1'])

    owed.push(answeredRow(2, 'oc_dm'))
    await bridge.drainReplies(APP)

    expect(deleted).toEqual(['om_card_1', 'om_card_2'])
    close()
  })

  it('keeps a card installed while an earlier card of the same turn is being deleted', async () => {
    const deleting = Promise.withResolvers<void>()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: recallAnsweredTurnCards only calls deleteMessage
    const client = { deleteMessage: () => deleting.promise } as unknown as LarkRestClient
    const turn: ActiveLarkTurnUi = {
      appId: APP,
      botName: 'Scout',
      chatId: 'oc_dm',
      isGroup: false,
      deliveryIds: ['om_msg_0001'],
      statusMessageId: 'om_card_a',
      lastPatchedAt: 0,
      startedAt: 0
    }
    const turns = new Map([['ext', [turn]]])

    const recalling = recallAnsweredTurnCards(turns, client, 'ext', ['om_msg_0001'])
    // A merged message moves its own card into the slot while card A is still being deleted.
    turn.statusMessageId = 'om_card_b'
    deleting.resolve()
    await recalling

    expect(turn.statusMessageId).toBe('om_card_b')
  })

  it('closes a status card only once when drainReplies and turn-ended race concurrently', async () => {
    const { bridge, routed, owed, deleted, endTurn, close } = setup({ outcome: 'accepted' })
    await bridge.dispatchInbound(routed('om_msg_0001'))
    owed.push(answeredRow(1, 'oc_dm'))

    // Fire drainReplies and turn-ended together without awaiting between them.
    const draining = bridge.drainReplies(APP)
    endTurn()
    await draining

    expect(deleted).toEqual(['om_card_1'])
    close()
  })
})
