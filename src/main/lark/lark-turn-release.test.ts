// Regression test ensuring in-turn status card release serializes through LarkConversationTurns.
import { describe, expect, it, vi } from 'vitest'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ConversationWatchListener } from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { ConnectorPromptCards } from '../external-conversations/connector-prompt-cards'
import { makeFakeJournal } from './__tests__/fake-reply-journal'
import { LarkBridge } from './lark-bridge'
import { larkConversationExternalId, larkReplyAccount } from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage, LarkRouter } from './lark-router'
import { LarkStateStore } from './lark-state-store'

const APP = 'cli_a1b2c3d4e5f60001'

describe('LarkBridge inTurn release serialization', () => {
  it('waits for an in-flight turn-ended before releasing an inTurn slot so its card is not merged into an exiting turn', async () => {
    let replySeq = 0
    const deleted: string[] = []
    const rawClient = {
      addReaction: vi.fn(async () => ({ reactionId: 'r' })),
      deleteReaction: vi.fn(async () => undefined),
      sendMessage: vi.fn(async () => ({ messageId: `om_send_${++replySeq}` })),
      replyMessage: vi.fn(async () => ({
        messageId: `om_reply_${++replySeq}`,
        threadId: 'omt_1'
      })),
      deleteMessage: vi.fn(async (id: string) => {
        deleted.push(id)
      }),
      patchCardMessage: vi.fn(async (_messageId: string, _card: unknown) => undefined)
    }
    const listeners = new Set<ConversationWatchListener>()
    const linked = new Set<string>()
    const send2Started = Promise.withResolvers<void>()
    const send2Gate = Promise.withResolvers<{ outcome: 'accepted'; inTurn: true }>()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double; LarkBridge only calls watch, linkedChat, start and send here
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
      send: async () => {
        send2Started.resolve()
        return send2Gate.promise
      }
    } as unknown as ExternalConversationSeam

    const store = new LarkStateStore(':memory:')
    const promptCards = new ConnectorPromptCards(() => '')
    const { journal, rows } = makeFakeJournal()
    const bridge = new LarkBridge({
      seam: () => seam,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this test never reads the host
      host: () => ({}) as never,
      stateStore: store,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double; LarkBridge only calls the client methods defined above
      getClient: () => rawClient as unknown as LarkRestClient,
      listConnectedAppIds: () => [APP],
      getBotNameForApp: () => 'Scout',
      getRouter: () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: LarkBridge only reads promptCards here
        ({ promptCards }) as unknown as LarkRouter,
      replyJournal: () => journal,
      now: () => 1_700_000_000_000
    })

    const bot = makeTestBot({ id: 'bot-1', name: 'Scout' })
    const groupMention = (messageId: string): LarkRoutedMessage =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dispatch reads only the fields set here
      ({
        app: { appId: APP },
        bot,
        event: {
          appId: APP,
          messageId,
          chatId: 'oc_group',
          chatType: 'group',
          msgType: 'text',
          content: '',
          senderOpenId: 'ou_owner',
          senderType: 'user',
          mentions: []
        },
        text: messageId,
        senderName: 'Alice',
        role: 'owner',
        isGroup: true,
        mentionedBot: true,
        teammateContext: []
      }) as unknown as LarkRoutedMessage

    const emit = (event: Record<string, unknown>) => {
      for (const listener of listeners) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: LarkBridge reads only the seam event fields provided here
        listener(event as never)
      }
    }
    const pendingCards = () =>
      store
        .listPendingStatusCards(APP)
        .map(({ messageId, deliveryIds }) => ({ messageId, deliveryIds }))

    const externalId = larkConversationExternalId(APP, 'omt_1')
    const conversation = { source: 'lark' as const, externalId }

    try {
      await bridge.dispatchInbound(groupMention('om_msg_0001'))
      emit({
        kind: 'turn-started',
        conversation,
        at: 1001,
        answers: ['om_msg_0001'],
        deliveryId: 'om_msg_0001'
      })
      emit({
        kind: 'prompt',
        conversation,
        answers: ['om_msg_0001'],
        prompt: {
          promptId: 'prompt_1',
          kind: 'approval',
          tool: 'bash',
          summary: 'Run tests',
          options: [{ id: 'allow', label: 'Allow' }]
        }
      })
      await vi.waitFor(() => expect(rawClient.replyMessage).toHaveBeenCalledTimes(2))

      const order: string[] = []
      const dispatch2 = bridge.dispatchInbound(groupMention('om_msg_0002')).then(() => {
        order.push('dispatch2:settled')
      })
      await send2Started.promise
      expect(pendingCards()).toEqual([{ messageId: 'om_reply_3', deliveryIds: ['om_msg_0002'] }])

      const retireStarted = Promise.withResolvers<void>()
      const retireGate = Promise.withResolvers<void>()
      rawClient.patchCardMessage.mockImplementation(async (messageId) => {
        if (messageId !== 'om_reply_2') {
          return
        }
        order.push('turn-ended:retire-start')
        retireStarted.resolve()
        await retireGate.promise
        order.push('turn-ended:retire-end')
      })

      emit({
        kind: 'turn-ended',
        conversation,
        stateOnly: true,
        answers: ['om_msg_0001'],
        turnId: 1001
      })
      await retireStarted.promise

      send2Gate.resolve({ outcome: 'accepted', inTurn: true })
      await new Promise<void>((resolve) => setImmediate(resolve))

      expect(pendingCards()).toEqual([{ messageId: 'om_reply_3', deliveryIds: ['om_msg_0002'] }])
      expect(order).toEqual(['turn-ended:retire-start'])

      retireGate.resolve()
      await dispatch2

      expect(order).toEqual([
        'turn-ended:retire-start',
        'turn-ended:retire-end',
        'dispatch2:settled'
      ])
      expect(pendingCards()).toEqual([{ messageId: 'om_reply_3', deliveryIds: ['om_msg_0002'] }])

      rows.push({
        account: larkReplyAccount(APP),
        deliveryId: 'om_msg_0001',
        conversation,
        sessionId: 's1',
        epoch: 'ep_1',
        messageId: 'om_msg_0001',
        queued: false,
        fill: {
          outcome: 'answered',
          prose: 'answer 1',
          answerDeliveryId: 'om_msg_0001',
          filledAt: 1
        }
      })
      await bridge.drainReplies(APP)
      expect(rows).toEqual([])
      expect(deleted).not.toContain('om_reply_3')
      expect(pendingCards()).toEqual([{ messageId: 'om_reply_3', deliveryIds: ['om_msg_0002'] }])
    } finally {
      bridge.stopWatching()
      store.close()
    }
  })

  it('ignores a queued inTurn release when its captured slot was already ended and replaced by a new turn', async () => {
    let sendSeq = 0
    const deleted: string[] = []
    const order: string[] = []
    const patchedCards: string[] = []
    const rawClient = {
      addReaction: vi.fn(async () => ({ reactionId: 'r' })),
      deleteReaction: vi.fn(async () => undefined),
      sendMessage: vi.fn(async () => {
        const messageId = `om_card_${++sendSeq}`
        if (messageId === 'om_card_3') {
          order.push('turn2:open-card')
        }
        return { messageId }
      }),
      replyMessage: vi.fn(async () => ({ messageId: `om_reply_${++sendSeq}` })),
      deleteMessage: vi.fn(async (id: string) => {
        deleted.push(id)
      }),
      patchCardMessage: vi.fn(async (messageId: string, _card: unknown) => {
        patchedCards.push(messageId)
      })
    }

    const listeners = new Set<ConversationWatchListener>()
    const linked = new Set<string>()
    const start1Started = Promise.withResolvers<void>()
    const start1Gate = Promise.withResolvers<{ initial: { outcome: 'accepted'; inTurn: true } }>()
    const cancelSpy = vi.fn(async () => ({ outcome: 'accepted' as const }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double; LarkBridge only calls watch, linkedChat, start, send and cancel here
    const seam = {
      watch: (_host: unknown, listener: ConversationWatchListener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      linkedChat: (key: { externalId: string }) =>
        linked.has(key.externalId) ? { sessionId: 's1' } : null,
      start: async (_h: unknown, key: { externalId: string }) => {
        linked.add(key.externalId)
        start1Started.resolve()
        return start1Gate.promise
      },
      send: async () => ({ outcome: 'accepted' as const }),
      cancel: cancelSpy
    } as unknown as ExternalConversationSeam

    const store = new LarkStateStore(':memory:')
    const promptCards = new ConnectorPromptCards(() => '')
    const { journal } = makeFakeJournal()
    let nowMs = 1_700_000_000_000
    const bridge = new LarkBridge({
      seam: () => seam,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this test never reads the host
      host: () => ({}) as never,
      stateStore: store,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double; LarkBridge only calls the client methods defined above
      getClient: () => rawClient as unknown as LarkRestClient,
      listConnectedAppIds: () => [APP],
      getBotNameForApp: () => 'Scout',
      getRouter: () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: LarkBridge only reads promptCards here
        ({ promptCards }) as unknown as LarkRouter,
      replyJournal: () => journal,
      now: () => nowMs
    })

    const bot = makeTestBot({ id: 'bot-1', name: 'Scout' })
    const dmMessage = (messageId: string): LarkRoutedMessage =>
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

    const emit = (event: Record<string, unknown>) => {
      for (const listener of listeners) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: LarkBridge reads only the seam event fields provided here
        listener(event as never)
      }
    }
    const pendingCards = () =>
      store
        .listPendingStatusCards(APP)
        .map(({ messageId, deliveryIds }) => ({ messageId, deliveryIds }))

    const externalId = larkConversationExternalId(APP, 'oc_dm')
    const conversation = { source: 'lark' as const, externalId }

    try {
      const dispatch1 = bridge.dispatchInbound(dmMessage('om_msg_0001')).then(() => {
        order.push('dispatch1:settled')
      })
      await start1Started.promise
      expect(pendingCards()).toEqual([{ messageId: 'om_card_1', deliveryIds: ['om_msg_0001'] }])

      emit({
        kind: 'turn-started',
        conversation,
        at: 1001,
        answers: ['om_msg_0001'],
        deliveryId: 'om_msg_0001'
      })
      emit({
        kind: 'prompt',
        conversation,
        answers: ['om_msg_0001'],
        prompt: {
          promptId: 'prompt_1',
          kind: 'approval',
          tool: 'bash',
          summary: 'Run tests',
          options: [{ id: 'allow', label: 'Allow' }]
        }
      })
      await vi.waitFor(() => expect(rawClient.sendMessage).toHaveBeenCalledTimes(2))

      const retireStarted = Promise.withResolvers<void>()
      const retireGate = Promise.withResolvers<void>()
      rawClient.patchCardMessage.mockImplementation(async (messageId) => {
        patchedCards.push(messageId)
        if (messageId !== 'om_card_2') {
          return
        }
        order.push('turn-ended:retire-start')
        retireStarted.resolve()
        await retireGate.promise
        order.push('turn-ended:retire-end')
      })

      emit({
        kind: 'turn-ended',
        conversation,
        stateOnly: true,
        answers: ['om_msg_0001'],
        turnId: 1001
      })
      await retireStarted.promise

      // Queue turn 2's openTurn behind turn-ended before turn 1's inTurn release queues behind it.
      const dispatch2 = bridge.dispatchInbound(dmMessage('om_msg_0002'))
      await vi.waitFor(() =>
        expect(rawClient.addReaction).toHaveBeenCalledWith('om_msg_0002', 'OnIt')
      )
      await new Promise<void>((resolve) => setImmediate(resolve))

      start1Gate.resolve({ initial: { outcome: 'accepted', inTurn: true } })
      await new Promise<void>((resolve) => setImmediate(resolve))

      retireGate.resolve()
      await Promise.all([dispatch1, dispatch2])

      expect(order).toEqual([
        'turn-ended:retire-start',
        'turn-ended:retire-end',
        'turn2:open-card',
        'dispatch1:settled'
      ])
      expect(pendingCards()).toEqual([{ messageId: 'om_card_3', deliveryIds: ['om_msg_0002'] }])
      expect(deleted).toContain('om_card_1')
      expect(deleted).not.toContain('om_card_3')

      emit({
        kind: 'turn-started',
        conversation,
        at: 2002,
        answers: ['om_msg_0002'],
        deliveryId: 'om_msg_0002'
      })
      nowMs += 10_000
      emit({
        kind: 'activity',
        conversation,
        turnId: 2002,
        answers: ['om_msg_0002'],
        text: 'Running turn 2'
      })
      await vi.waitFor(() => expect(patchedCards).toContain('om_card_3'))
      expect(patchedCards).not.toContain('om_card_1')

      await bridge.cancelConversation(APP, externalId, 'om_card_1')
      expect(cancelSpy).toHaveBeenLastCalledWith(
        expect.anything(),
        conversation,
        expect.any(String),
        1001
      )
      await bridge.cancelConversation(APP, externalId, 'om_card_3')
      expect(cancelSpy).toHaveBeenLastCalledWith(
        expect.anything(),
        conversation,
        expect.any(String),
        2002
      )
    } finally {
      bridge.stopWatching()
      store.close()
    }
  })
})
