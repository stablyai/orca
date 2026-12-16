import { describe, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ConversationWatchListener } from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { ConnectorPromptCards } from '../external-conversations/connector-prompt-cards'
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
    addReaction: vi.fn(async (messageId: string) => ({ reactionId: `r_${messageId}` })),
    deleteReaction: vi.fn(async (_messageId: string, _reactionId: string) => {}),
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
    patchCardMessage: vi.fn(async (_messageId: string, _card: unknown) => {}),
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
  let nowMs = 1_700_000_000_000
  const bridge = new LarkBridge({
    seam: () => seam,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these tests never read the host
    host: () => ({}) as never,
    stateStore: store,
    getClient: () => client,
    listConnectedAppIds: () => [APP],
    getBotNameForApp: () => 'Scout',
    getRouter: () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge only reads promptCards here
      ({ promptCards: new ConnectorPromptCards(() => '') }) as unknown as LarkRouter,
    replyJournal: () => journal,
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
  const emitActivity = (text: string) => {
    for (const listener of listeners) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge reads only kind, conversation and text
      listener({
        kind: 'activity',
        conversation: { source: 'lark', externalId },
        text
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
    bridge,
    routed,
    owed,
    sent,
    deleted,
    journal,
    endTurn,
    emitActivity,
    advanceNow,
    close,
    store,
    raw
  }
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

  it("updates a running turn's own card in place when its answer drains before the turn ends", async () => {
    const { bridge, routed, owed, deleted, raw, close } = setup({ outcome: 'accepted' })
    await bridge.dispatchInbound(routed('om_msg_0001')) // status card om_card_1

    owed.push(answeredRow(1, 'oc_dm'))
    await bridge.drainReplies(APP)

    expect(deleted).toEqual([])
    expect(raw.patchCardMessage).toHaveBeenCalledTimes(1)
    expect(raw.patchCardMessage).toHaveBeenCalledWith(
      'om_card_1',
      expect.objectContaining({ schema: '2.0' })
    )
    expect(raw.sendMessage).toHaveBeenCalledTimes(1)
    close()
  })

  it('keeps a failed fallback recall pending after the answer is sent until a later sweep succeeds', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { bridge, routed, owed, sent, deleted, store, raw, close } = setup({
      outcome: 'accepted'
    })
    await bridge.dispatchInbound(routed('om_msg_0001'))
    owed.push(answeredRow(1, 'oc_dm'))
    const patchFail = vi.spyOn(raw, 'patchCardMessage').mockRejectedValue(new Error('patch failed'))
    const unavailable = vi.spyOn(raw, 'deleteMessage').mockRejectedValue(new Error('offline'))
    await bridge.drainReplies(APP)

    expect(sent.has('om_msg_0001')).toBe(true)
    expect(store.listPendingStatusCards(APP).map((card) => card.messageId)).toEqual(['om_card_1'])

    patchFail.mockRestore()
    unavailable.mockRestore()
    await bridge.drainReplies(APP)
    expect(deleted).toEqual(['om_card_1'])
    expect(store.listPendingStatusCards(APP)).toEqual([])
    close()
  })

  it("updates the running turn's card in place when a message merged into it is answered", async () => {
    const { bridge, routed, owed, deleted, raw, close } = setup({
      outcome: 'accepted',
      inTurn: true
    })
    await bridge.dispatchInbound(routed('om_msg_0001')) // turn 1, status card om_card_1
    await bridge.dispatchInbound(routed('om_msg_0002')) // merged into turn 1; om_card_2 moves to it
    expect(deleted).toEqual(['om_card_1'])

    owed.push(answeredRow(2, 'oc_dm'))
    await bridge.drainReplies(APP)

    expect(deleted).toEqual(['om_card_1'])
    expect(raw.patchCardMessage).toHaveBeenCalledTimes(1)
    expect(raw.patchCardMessage).toHaveBeenCalledWith(
      'om_card_2',
      expect.objectContaining({ schema: '2.0' })
    )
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

  it('updates a status card in place once without recall when drainReplies and turn-ended race concurrently', async () => {
    const { bridge, routed, owed, deleted, raw, endTurn, close } = setup({ outcome: 'accepted' })
    await bridge.dispatchInbound(routed('om_msg_0001'))
    owed.push(answeredRow(1, 'oc_dm'))

    // Fire drainReplies and turn-ended together without awaiting between them.
    const draining = bridge.drainReplies(APP)
    endTurn()
    await draining

    expect(deleted).toEqual([])
    expect(raw.patchCardMessage).toHaveBeenCalledTimes(1)
    expect(raw.patchCardMessage).toHaveBeenCalledWith(
      'om_card_1',
      expect.objectContaining({ schema: '2.0' })
    )
    close()
  })

  it('waits for an in-flight activity patch before applying the final answer patch', async () => {
    const { bridge, routed, owed, emitActivity, advanceNow, raw, close } = setup({
      outcome: 'accepted'
    })
    const patchOrder: string[] = []
    const activityGate = Promise.withResolvers<void>()
    let firstPatch = true
    vi.spyOn(raw, 'patchCardMessage').mockImplementation(async (_id, card) => {
      const content = JSON.stringify(card)
      if (firstPatch) {
        firstPatch = false
        patchOrder.push('activity:start')
        await activityGate.promise
        patchOrder.push('activity:end')
        return
      }
      patchOrder.push(content.includes('answer 1') ? 'answer' : 'other')
    })

    await bridge.dispatchInbound(routed('om_msg_0001'))
    advanceNow(10_000)
    emitActivity('Running tests…')
    await vi.waitFor(() => expect(patchOrder).toEqual(['activity:start']))

    owed.push(answeredRow(1, 'oc_dm'))
    const drainPromise = bridge.drainReplies(APP)
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(patchOrder).toEqual(['activity:start'])
    activityGate.resolve()
    await drainPromise

    expect(patchOrder).toEqual(['activity:start', 'activity:end', 'answer'])
    close()
  })

  it('does not let a concurrent inbound message recall a status card whose final update is in flight', async () => {
    const { bridge, routed, owed, deleted, emitActivity, advanceNow, raw, close } = setup({
      outcome: 'accepted'
    })
    const activityGate = Promise.withResolvers<void>()
    let firstPatch = true
    vi.spyOn(raw, 'patchCardMessage').mockImplementation(async () => {
      if (firstPatch) {
        firstPatch = false
        await activityGate.promise
      }
    })

    await bridge.dispatchInbound(routed('om_msg_0001'))
    advanceNow(10_000)
    emitActivity('Reading files…')
    await vi.waitFor(() => expect(raw.patchCardMessage).toHaveBeenCalledTimes(1))

    // Answer 1 claims om_card_1 and waits on the in-flight activity PATCH before writing patchedAnswerDeliveryId.
    owed.push(answeredRow(1, 'oc_dm'))
    const drainPromise = bridge.drainReplies(APP)
    await new Promise<void>((resolve) => setImmediate(resolve))

    // Inbound 2 arrives while Answer 1 holds final-update ownership of om_card_1: must not recall om_card_1.
    await bridge.dispatchInbound(routed('om_msg_0002'))
    expect(deleted).toEqual([])

    activityGate.resolve()
    await drainPromise

    expect(deleted).toEqual([])
    expect(raw.patchCardMessage).toHaveBeenCalledTimes(2)
    expect(raw.patchCardMessage).toHaveBeenLastCalledWith(
      'om_card_1',
      expect.objectContaining({
        body: expect.objectContaining({
          elements: expect.arrayContaining([expect.objectContaining({ content: 'answer 1' })])
        })
      })
    )
    close()
  })

  it('delivers a non-outbox owned turn-ended reply once via the outbox without also patching the active status card', async () => {
    const { bridge, routed, deleted, raw, endTurn, close } = setup({ outcome: 'accepted' })
    await bridge.dispatchInbound(routed('om_msg_0001'))
    const sendsBefore = raw.sendMessage.mock.calls.length

    endTurn({
      stateOnly: false,
      origin: 'delivery',
      paneKey: 'pane:1',
      turnId: 7,
      at: 1_700_000_005_000,
      lastAssistantMessage: 'single-owner worker report'
    })

    await vi.waitFor(() => expect(raw.sendMessage).toHaveBeenCalledTimes(sendsBefore + 1))
    expect(deleted).toEqual(['om_card_1'])
    expect(raw.patchCardMessage).not.toHaveBeenCalled()
    expect(JSON.stringify(raw.sendMessage.mock.calls.at(-1))).toContain(
      'single-owner worker report'
    )
    close()
  })

  it('falls back to direct delivery once when enqueueFilled rejects', async () => {
    const { bridge, routed, journal, raw, endTurn, close } = setup({ outcome: 'accepted' })
    await bridge.dispatchInbound(routed('om_msg_0001'))
    const sendsBefore = raw.sendMessage.mock.calls.length
    vi.spyOn(journal, 'enqueueFilled').mockRejectedValueOnce(new Error('journal_write_failed'))

    endTurn({
      stateOnly: false,
      origin: 'delivery',
      paneKey: 'pane:1',
      turnId: 8,
      at: 1_700_000_006_000,
      lastAssistantMessage: 'fallback-delivered report'
    })

    await vi.waitFor(() => expect(raw.patchCardMessage).toHaveBeenCalledTimes(1))
    expect(JSON.stringify(raw.patchCardMessage.mock.calls[0])).toContain(
      'fallback-delivered report'
    )
    expect(raw.sendMessage).toHaveBeenCalledTimes(sendsBefore)
    close()
  })
})

describe('LarkBridge acknowledgement reaction', () => {
  it('removes the OnIt reaction from the message once its turn ends', async () => {
    const { bridge, routed, endTurn, raw, close } = setup({ outcome: 'accepted' })
    await bridge.dispatchInbound(routed('om_msg_0001'))
    expect(raw.addReaction).toHaveBeenCalledWith('om_msg_0001', 'OnIt')
    expect(raw.deleteReaction).not.toHaveBeenCalled()

    endTurn()
    await vi.waitFor(() =>
      expect(raw.deleteReaction).toHaveBeenCalledWith('om_msg_0001', 'r_om_msg_0001')
    )
    close()
  })

  it('keeps the reaction on a message merged into a running turn until that turn ends', async () => {
    const { bridge, routed, endTurn, raw, close } = setup({ outcome: 'accepted', inTurn: true })
    await bridge.dispatchInbound(routed('om_msg_0001'))
    await bridge.dispatchInbound(routed('om_msg_0002')) // merged into turn 1
    expect(raw.deleteReaction).not.toHaveBeenCalled()

    endTurn()
    await vi.waitFor(() => expect(raw.deleteReaction).toHaveBeenCalledTimes(2))
    expect(raw.deleteReaction).toHaveBeenCalledWith('om_msg_0001', 'r_om_msg_0001')
    expect(raw.deleteReaction).toHaveBeenCalledWith('om_msg_0002', 'r_om_msg_0002')
    close()
  })
})
