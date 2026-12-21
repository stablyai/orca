import { describe, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ConversationWatchListener } from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { ConnectorAckReactions } from '../external-conversations/connector-ack-reactions'
import { ConnectorPromptCards } from '../external-conversations/connector-prompt-cards'
import { LocalTurnUi } from '../local-connectors/turn-ui'
import { LarkBridge } from './lark-bridge'
import type { LarkReplyDrainer } from './lark-reply-drainer'
import { settleLarkTurnEnd } from './lark-status-card-updater'
import { recallAnsweredTurnCards, type LarkTurnContext } from './lark-status-cards'
import { LarkApiError } from './lark-http-transport'
import { larkConversationExternalId, larkReplyAccount } from './lark-message-text'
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

function answeredRow(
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

function setup(send: { outcome: 'accepted'; inTurn?: boolean }, handoff = false) {
  const { client, deleted, raw } = fakeClient()
  const listeners = new Set<ConversationWatchListener>()
  const linked = new Set<string>()
  const cancelSpy = vi.fn(async () => ({ outcome: 'accepted' as const }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double; LarkBridge only calls watch, linkedChat, start, send and cancel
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
    send: async () => send,
    cancel: cancelSpy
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
    raw
  }
}

describe('LarkBridge status card recall', () => {
  it("does not recall the next turn's live status card when the previous turn's answer drains", async () => {
    const { bridge, routed, owed, sent, deleted, endTurn, close } = setup({ outcome: 'accepted' })
    await bridge.dispatchInbound(routed('om_msg_0001')) // turn 1, status card om_card_1
    // Turn 1 ends state-only (its answer goes through the outbox), then turn 2 opens om_card_2.
    endTurn()
    await bridge.dispatchInbound(routed('om_msg_0002')) // turn 2, status card om_card_2
    expect(deleted).toEqual(['om_card_1'])

    owed.push(answeredRow(1, 'oc_dm'))
    await bridge.drainReplies(APP)
    expect(sent.has('om_msg_0001')).toBe(true)

    // Turn 2 is still running: its "Working…" card with the Stop button must stay.
    expect(deleted).not.toContain('om_card_2')
    close()
  })

  it("folds a running turn's own card and posts the answer as a new message when its answer drains before the turn ends", async () => {
    const { bridge, routed, owed, deleted, raw, close } = setup({ outcome: 'accepted' })
    await bridge.dispatchInbound(routed('om_msg_0001')) // status card om_card_1

    owed.push(answeredRow(1, 'oc_dm'))
    await bridge.drainReplies(APP)

    expect(deleted).toEqual([])
    expect(raw.patchCardMessage).toHaveBeenCalledTimes(1)
    expect(raw.patchCardMessage).toHaveBeenCalledWith(
      'om_card_1',
      expect.objectContaining({
        schema: '2.0',
        config: expect.objectContaining({ width_mode: 'compact' })
      })
    )
    expect(raw.sendMessage).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(raw.sendMessage.mock.calls[1]?.[0]?.content)).toContain('answer 1')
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

  it("reuses the running turn's single status card when a mid-turn follow-up arrives and threads turnId into Stop", async () => {
    const { bridge, routed, owed, deleted, raw, emitActivity, advanceNow, close } = setup({
      outcome: 'accepted'
    })
    await bridge.dispatchInbound(routed('om_msg_0001')) // turn 1, status card om_card_1
    await bridge.dispatchInbound(routed('om_msg_0002')) // steers into turn 1; reuses om_card_1
    expect(deleted).toEqual([])
    expect(raw.sendMessage).toHaveBeenCalledTimes(1)

    advanceNow(10_000)
    emitActivity('Running tests…')
    await vi.waitFor(() => expect(raw.patchCardMessage).toHaveBeenCalledTimes(1))

    owed.push(answeredRow(1, 'oc_dm', 'ans-steered'), answeredRow(2, 'oc_dm', 'ans-steered'))
    await bridge.drainReplies(APP)

    expect(deleted).toEqual([])
    expect(raw.patchCardMessage).toHaveBeenCalledTimes(2)
    expect(raw.patchCardMessage).toHaveBeenLastCalledWith(
      'om_card_1',
      expect.objectContaining({ schema: '2.0' })
    )
    close()
  })

  it('keeps the status card live and rebinds Stop when a mid-turn follow-up becomes its own turn', async () => {
    const {
      bridge,
      routed,
      owed,
      deleted,
      externalId,
      cancelSpy,
      startTurn,
      endTurn,
      emitActivity,
      advanceNow,
      store,
      raw,
      close
    } = setup({ outcome: 'accepted' })
    await bridge.dispatchInbound(routed('om_msg_0001'))
    startTurn(1001, 'om_msg_0001')
    await bridge.dispatchInbound(routed('om_msg_0002'))
    expect(raw.sendMessage).toHaveBeenCalledTimes(1)

    // Turn 1 patches om_card_1 with turnId 1001.
    advanceNow(10_000)
    emitActivity('Working on 1…')
    await vi.waitFor(() => expect(raw.patchCardMessage).toHaveBeenCalledTimes(1))

    // Turn 1 ends answering only om_msg_0001: its reply posts standalone, and om_card_1 stays live for om_msg_0002.
    owed.push(answeredRow(1, 'oc_dm'))
    endTurn({ turnId: 1001, answerDeliveryId: 'om_msg_0001' })
    await vi.waitFor(() => expect(raw.sendMessage).toHaveBeenCalledTimes(2))
    expect(deleted).toEqual([])
    expect(raw.patchCardMessage).toHaveBeenCalledTimes(1)
    expect(store.listPendingStatusCards(APP).map((c) => c.deliveryIds)).toEqual([['om_msg_0002']])

    // Turn 2 starts for om_msg_0002: tapping Stop on om_card_1 targets turnId 2002 even with stale button payload 1001.
    startTurn(2002, 'om_msg_0002')
    await bridge.cancelConversation(APP, externalId, 'om_card_1', 1001)
    expect(cancelSpy).toHaveBeenLastCalledWith(
      expect.anything(),
      { source: 'lark', externalId },
      expect.any(String),
      2002
    )

    // Turn 2's activity updates om_card_1, and Turn 2's answer patches om_card_1 in place.
    advanceNow(10_000)
    emitActivity('Working on 2…')
    await vi.waitFor(() => expect(raw.patchCardMessage).toHaveBeenCalledTimes(2))
    owed.push(answeredRow(2, 'oc_dm'))
    endTurn({ turnId: 2002, answerDeliveryId: 'om_msg_0002' })
    await vi.waitFor(() => expect(raw.patchCardMessage).toHaveBeenCalledTimes(3))
    expect(raw.patchCardMessage).toHaveBeenLastCalledWith(
      'om_card_1',
      expect.objectContaining({ schema: '2.0' })
    )
    expect(deleted).toEqual([])
    expect(store.listPendingStatusCards(APP)).toEqual([])
    close()
  })

  it('keeps a card installed while an earlier card of the same turn is being deleted', async () => {
    const deleting = Promise.withResolvers<void>()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: recallAnsweredTurnCards only calls deleteMessage
    const client = { deleteMessage: () => deleting.promise } as unknown as LarkRestClient
    const turnUi = new LocalTurnUi<LarkTurnContext, string>({
      removeStatus: async () => undefined
    })
    const slot = await turnUi.open({
      accountId: APP,
      externalId: 'ext',
      deliveryId: 'om_msg_0001',
      existingStatusRef: 'om_card_a',
      meta: {
        appId: APP,
        botName: 'Scout',
        chatId: 'oc_dm',
        isGroup: false,
        inboundMessageId: 'om_msg_0001'
      }
    })

    const recalling = recallAnsweredTurnCards(turnUi, client, 'ext', ['om_msg_0001'])
    // A merged message moves its own card into the slot while card A is still being deleted.
    slot.statusRef = 'om_card_b'
    deleting.resolve()
    await recalling

    expect(slot.statusRef).toBe('om_card_b')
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

  it('waits for an in-flight activity patch before applying the final fold patch', async () => {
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
      patchOrder.push(content.includes('Done') ? 'fold' : 'other')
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

    expect(patchOrder).toEqual(['activity:start', 'activity:end', 'fold'])
    expect(raw.sendMessage).toHaveBeenCalledTimes(2)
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
        body: {
          elements: [
            expect.objectContaining({
              tag: 'div',
              icon: { tag: 'standard_icon', token: 'yes_outlined', color: 'green' }
            })
          ]
        }
      })
    )
    expect(
      raw.sendMessage.mock.calls.some((call) =>
        JSON.stringify(call[0]?.content).includes('answer 1')
      )
    ).toBe(true)
    close()
  })

  it('locks the claimed card synchronously before reaction removal settles so a concurrent follow-up cannot delete it', async () => {
    const { bridge, routed, owed, deleted, raw, close } = setup({ outcome: 'accepted' })
    const deleteRxGate = Promise.withResolvers<void>()
    vi.spyOn(raw, 'deleteReaction').mockImplementation(() => deleteRxGate.promise)
    const patchGate = Promise.withResolvers<void>()
    vi.spyOn(raw, 'patchCardMessage').mockImplementation(() => patchGate.promise)

    await bridge.dispatchInbound(routed('om_msg_0001'))
    owed.push(answeredRow(1, 'oc_dm'))
    const drainPromise = bridge.drainReplies(APP)
    await vi.waitFor(() => expect(raw.patchCardMessage).toHaveBeenCalledTimes(1))

    // Even with deleteReaction still pending, om_card_1 is already locked and patched without waiting.
    await bridge.dispatchInbound(routed('om_msg_0002'))
    expect(deleted).toEqual([])

    patchGate.resolve()
    await vi.waitFor(() => expect(raw.deleteReaction).toHaveBeenCalledWith('om_msg_0001', 'r'))
    deleteRxGate.resolve()
    await drainPromise
    expect(deleted).toEqual([])
    close()
  })

  it('patches 1-line status + inline plan steps mid-turn, settles to 1-line Done, and posts a clean reply card', async () => {
    const { bridge, routed, owed, emitActivity, advanceNow, endTurn, raw, close } = setup({
      outcome: 'accepted'
    })
    await bridge.dispatchInbound(routed('om_msg_0001'))

    expect(raw.sendMessage.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        content: expect.objectContaining({
          config: {
            wide_screen_mode: true,
            update_multi: true,
            width_mode: 'compact',
            summary: { content: 'Working…' }
          },
          body: { elements: [expect.objectContaining({ tag: 'column_set' })] }
        })
      })
    )

    // Simple turn: raw tool activity updates only the single live status line, never adding a Steps panel.
    advanceNow(3_500)
    emitActivity('Editing README.md')
    await vi.waitFor(() => expect(raw.patchCardMessage).toHaveBeenCalledTimes(1))
    expect(raw.patchCardMessage.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({
        config: {
          wide_screen_mode: true,
          update_multi: true,
          width_mode: 'compact',
          summary: { content: 'Editing README.md' }
        },
        body: { elements: [expect.objectContaining({ tag: 'column_set' })] }
      })
    )

    // Explicit plan steps render inline as notation markdown with no raw tool calls mixed in.
    advanceNow(3_500)
    emitActivity('Editing README.md', [
      { title: 'Check Quick Start links in README.md', status: 'completed' },
      { title: 'Fix typo and broken anchor in README.md', status: 'in_progress' },
      { title: 'Verify headings in CONTRIBUTING.md', status: 'pending' }
    ])
    await vi.waitFor(() => expect(raw.patchCardMessage).toHaveBeenCalledTimes(2))
    expect(raw.patchCardMessage.mock.calls[1]?.[1]).toEqual(
      expect.objectContaining({
        config: {
          wide_screen_mode: true,
          update_multi: true,
          width_mode: 'compact',
          summary: { content: 'Editing README.md' }
        },
        body: {
          elements: [
            expect.objectContaining({ tag: 'column_set' }),
            {
              tag: 'markdown',
              text_size: 'notation',
              content: [
                '<font color="grey">✓ Check Quick Start links in README.md</font>',
                '▸ **Fix typo and broken anchor in README.md**',
                '<font color="grey">○ Verify headings in CONTRIBUTING.md</font>'
              ].join('\n')
            }
          ]
        }
      })
    )

    // Turn completion settles to 1-line "Done · 18s" with green check icon (no Steps panel) + reply card below.
    endTurn()
    owed.push({
      ...answeredRow(1, 'oc_dm'),
      fill: {
        outcome: 'answered',
        prose: 'Fixed the typo in README.md and verified the anchor.',
        answerDeliveryId: 'om_msg_0001',
        tookMs: 18_000,
        filledAt: 1_700_000_018_000
      }
    })
    await bridge.drainReplies(APP)

    expect(raw.patchCardMessage).toHaveBeenCalledTimes(3)
    const foldedCard = raw.patchCardMessage.mock.calls[2]?.[1]
    expect(JSON.stringify(foldedCard)).not.toContain('"tag":"button"')
    expect(JSON.stringify(foldedCard)).not.toContain('collapsible_panel')
    expect(foldedCard).toEqual({
      schema: '2.0',
      config: {
        wide_screen_mode: true,
        update_multi: true,
        width_mode: 'compact',
        summary: { content: 'Done · 18s' }
      },
      body: {
        elements: [
          {
            tag: 'div',
            icon: { tag: 'standard_icon', token: 'yes_outlined', color: 'green' },
            text: { tag: 'plain_text', content: 'Done · 18s', lines: 1 }
          }
        ]
      }
    })
    expect(raw.sendMessage).toHaveBeenCalledTimes(2)
    expect(raw.sendMessage.mock.calls[1]?.[0]?.content).toEqual({
      schema: '2.0',
      config: {
        wide_screen_mode: true,
        update_multi: true,
        summary: { content: 'Fixed the typo in README.md and verified the anchor.' }
      },
      body: {
        elements: [
          { tag: 'markdown', content: 'Fixed the typo in README.md and verified the anchor.' },
          { tag: 'markdown', content: '<font color="grey">Scout</font>' }
        ]
      }
    })
    close()
  })

  it('flushes throttled activity at the end of the 3s window and cancels the timer on turn end or dispose', async () => {
    vi.useFakeTimers()
    try {
      const { bridge, routed, owed, emitActivity, advanceNow, endTurn, raw, close } = setup({
        outcome: 'accepted'
      })
      await bridge.dispatchInbound(routed('om_msg_0001'))

      // Two activities arrive within the initial 3s throttle window: neither patches immediately, one trailing timer schedules.
      advanceNow(1_000)
      emitActivity('Reading package.json')
      await vi.advanceTimersByTimeAsync(500)
      advanceNow(500)
      emitActivity('Running ls -la')
      await vi.advanceTimersByTimeAsync(1_400)
      expect(raw.patchCardMessage).not.toHaveBeenCalled()

      // At the end of the 3s window, a single trailing patch flushes the latest 1-line status with no Steps panel.
      advanceNow(1_500)
      await vi.advanceTimersByTimeAsync(150)
      expect(raw.patchCardMessage).toHaveBeenCalledTimes(1)
      expect(raw.patchCardMessage.mock.calls[0]?.[1]).toEqual(
        expect.objectContaining({
          config: expect.objectContaining({ summary: { content: 'Running ls -la' } }),
          body: { elements: [expect.objectContaining({ tag: 'column_set' })] }
        })
      )

      // Another throttled activity right before turn end must NOT fire after the turn settles.
      advanceNow(500)
      emitActivity('Editing report.md')
      await vi.advanceTimersByTimeAsync(0)
      endTurn()
      owed.push({
        ...answeredRow(1, 'oc_dm'),
        fill: {
          outcome: 'answered',
          prose: 'Finished quickly.',
          answerDeliveryId: 'om_msg_0001',
          tookMs: 4_000,
          filledAt: 1_700_000_004_000
        }
      })
      await bridge.drainReplies(APP)
      expect(raw.patchCardMessage).toHaveBeenCalledTimes(2)

      advanceNow(5_000)
      await vi.advanceTimersByTimeAsync(5_000)
      expect(raw.patchCardMessage).toHaveBeenCalledTimes(2)

      // Pending trailing timer on a new turn is also cancelled on dispose (stopWatching).
      await bridge.dispatchInbound(routed('om_msg_0002'))
      advanceNow(500)
      emitActivity('Checking logs')
      await vi.advanceTimersByTimeAsync(0)
      close()
      advanceNow(5_000)
      await vi.advanceTimersByTimeAsync(5_000)
      expect(raw.patchCardMessage).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not block a fallback reply when clearing the OnIt reaction never settles', async () => {
    const externalId = larkConversationExternalId(APP, 'oc_dm')
    const turnUi = new LocalTurnUi<LarkTurnContext, string>({
      removeStatus: async () => undefined
    })
    const slot = await turnUi.open({
      accountId: APP,
      externalId,
      deliveryId: 'om_msg_0001',
      existingStatusRef: 'om_card_1',
      meta: {
        appId: APP,
        botName: 'Scout',
        chatId: 'oc_dm',
        isGroup: false,
        inboundMessageId: 'om_msg_0001'
      }
    })
    expect(await turnUi.joinSlot(slot, 'om_msg_0002')).toBe(true)

    const clearGate = Promise.withResolvers<void>()
    let clearStarted = false
    const ackReactions = new ConnectorAckReactions<string>(async () => {
      clearStarted = true
      await clearGate.promise
    })
    ackReactions.track(APP, 'om_msg_0001', Promise.resolve('rx_1'), externalId)

    const handleTurnEnded = vi.fn(async () => undefined)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settleLarkTurnEnd only calls drain and handleTurnEnded
    const drainer = {
      drain: vi.fn(async () => undefined),
      handleTurnEnded
    } as unknown as LarkReplyDrainer

    let settled = false
    void settleLarkTurnEnd(
      turnUi,
      ackReactions,
      drainer,
      APP,
      {
        kind: 'turn-ended',
        conversation: { source: 'lark', externalId },
        worktreeId: 'ws-1',
        paneKey: 'pane-1',
        turnId: 1001,
        answerDeliveryId: 'om_msg_0001',
        stopReason: 'success',
        lastAssistantMessage: 'Fallback answer',
        at: 1_700_000_001_000
      },
      false,
      1_700_000_001_000
    ).then(() => {
      settled = true
    })

    await vi.waitFor(() => expect(settled).toBe(true))
    expect(handleTurnEnded).toHaveBeenCalledTimes(1)
    expect(clearStarted).toBe(true)
    expect(slot.deliveryIds).toEqual(['om_msg_0002'])

    clearGate.resolve()
  })
})

it.each(['answered', 'handoff', 'rejected', 'failed', 'cancelled'] as const)(
  'keeps one message throughout %s, including repeated drains',
  async (outcome) => {
    vi.stubEnv('ORCA_LARK_SINGLE_CARD_BOT_ID', 'bot-1')
    vi.stubEnv('ORCA_LARK_SINGLE_CARD_APP_ID', APP)
    vi.stubEnv('ORCA_LARK_SINGLE_CARD_CHAT_ID', 'oc_group')
    vi.stubEnv('ORCA_LARK_SINGLE_CARD_ENABLED', '1')
    const test = setup({ outcome: 'accepted' }, outcome === 'handoff')
    const { bridge, routed, store, owed, raw, close, emitActivity, advanceNow } = test
    try {
      store.upsertThread({
        appId: APP,
        threadId: 'oc_dm',
        rootMessageId: 'om_root',
        chatId: 'oc_group',
        botId: 'bot-1',
        now: 1
      })
      const msg = routed('om_msg_0001')
      Object.assign(msg, {
        isGroup: true,
        mentionedBot: true,
        existingThreadId: 'oc_dm',
        existingRootMessageId: 'om_root'
      })
      Object.assign(msg.event, { chatType: 'group', chatId: 'oc_group' })
      await bridge.dispatchInbound(msg)
      advanceNow(4000)
      emitActivity('Reading secret', [{ title: 'secret', status: 'in_progress' }])
      await vi.waitFor(() => expect(raw.patchCardMessage).toHaveBeenCalled())
      if (outcome === 'rejected') {
        raw.patchCardMessage.mockRejectedValueOnce(
          new LarkApiError({
            httpStatus: 400,
            code: 230001,
            apiMessage: 'invalid',
            path: '/open-apis/im/v1/messages/om_reply_1'
          })
        )
      }
      const answer = answeredRow(1, 'oc_dm')
      if (outcome !== 'rejected' && outcome !== 'handoff') {
        answer.fill!.outcome = outcome
      }
      owed.push(answer)
      await bridge.drainReplies(APP)
      await bridge.drainReplies(APP)
      if (outcome === 'handoff') {
        await vi.waitFor(() =>
          expect(JSON.stringify(raw.patchCardMessage.mock.calls.at(-1))).toContain('Completed')
        )
        expect(JSON.stringify(raw.patchCardMessage.mock.calls)).toContain('Waiting')
      }
      expect(raw.uploadImage).toHaveBeenCalledTimes(1)
      expect(JSON.stringify(raw.replyMessage.mock.calls)).toContain('img_test_loading')
      expect(raw.replyMessage.mock.calls[0][0]).toMatchObject({ uuid: 'om_msg_0001' })
      expect(raw.replyMessage).toHaveBeenCalledTimes(1)
      expect(raw.sendMessage).not.toHaveBeenCalled()
      expect(raw.patchCardMessage.mock.calls.every(([id]) => id === 'om_reply_1')).toBe(true)
      const patches = JSON.stringify(raw.patchCardMessage.mock.calls)
      expect(patches.match(/<at id=ou_owner>/g) ?? []).toHaveLength(
        answer.fill!.outcome === 'answered' ? 1 : 0
      )
      expect(raw.deleteMessage).not.toHaveBeenCalled()
      if (answer.fill!.outcome === 'answered' && outcome !== 'handoff') {
        expect(JSON.stringify(raw.patchCardMessage.mock.calls.at(-1))).toContain('answer 1')
      }
      expect(JSON.stringify(raw.patchCardMessage.mock.calls)).not.toContain('secret')
    } finally {
      close()
      vi.unstubAllEnvs()
    }
  }
)
