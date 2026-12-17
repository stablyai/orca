import { describe, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ConversationWatchListener } from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { ConnectorPromptCards } from '../external-conversations/connector-prompt-cards'
import { LocalTurnUi } from '../local-connectors/turn-ui'
import { LarkBridge } from './lark-bridge'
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

  it('patches expanded deduplicated steps mid-turn and folds them into the done answer card', async () => {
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
            summary: { content: 'Thinking…' }
          },
          body: { elements: [expect.objectContaining({ tag: 'column_set' })] }
        })
      })
    )

    // Throttled activity still records its step; later patches deduplicate repeated phases and plan snapshots.
    advanceNow(1_000)
    emitActivity('Reading files')
    advanceNow(3_000)
    emitActivity('Searching files', [
      { title: 'Inspect export query', status: 'in_progress' },
      { title: 'Summarize root cause', status: 'pending' }
    ])
    await vi.waitFor(() => expect(raw.patchCardMessage).toHaveBeenCalledTimes(1))

    advanceNow(3_500)
    emitActivity('Reading files', [
      { title: 'Inspect export query', status: 'completed' },
      { title: 'Summarize root cause', status: 'in_progress' }
    ])
    await vi.waitFor(() => expect(raw.patchCardMessage).toHaveBeenCalledTimes(2))

    expect(raw.patchCardMessage.mock.calls[1]?.[1]).toEqual(
      expect.objectContaining({
        config: {
          wide_screen_mode: true,
          update_multi: true,
          width_mode: 'compact',
          summary: { content: 'Reading files' }
        },
        body: {
          elements: [
            expect.objectContaining({ tag: 'column_set' }),
            expect.objectContaining({
              tag: 'collapsible_panel',
              expanded: true,
              header: expect.objectContaining({
                title: { tag: 'plain_text', content: 'Steps (4)' }
              }),
              elements: [
                {
                  tag: 'markdown',
                  content:
                    '✓ Searching files\n• **Reading files**\n✓ Inspect export query\n• **Summarize root cause**'
                }
              ]
            })
          ]
        }
      })
    )

    // End the turn BEFORE draining replies (shifting the in-memory queue) to verify persisted steps survive into Done.
    endTurn()
    owed.push({
      ...answeredRow(1, 'oc_dm'),
      fill: {
        outcome: 'answered',
        prose: 'Root cause: missing date filter on billing rollup.',
        answerDeliveryId: 'om_msg_0001',
        tookMs: 18_000,
        filledAt: 1_700_000_018_000
      }
    })
    await bridge.drainReplies(APP)

    expect(raw.patchCardMessage).toHaveBeenCalledTimes(3)
    const doneCard = raw.patchCardMessage.mock.calls[2]?.[1]
    expect(JSON.stringify(doneCard)).not.toContain('"tag":"button"')
    expect(doneCard).toEqual({
      schema: '2.0',
      config: {
        wide_screen_mode: true,
        update_multi: true,
        summary: { content: 'Root cause: missing date filter on billing rollup.' }
      },
      body: {
        elements: [
          expect.objectContaining({
            tag: 'collapsible_panel',
            expanded: false,
            header: expect.objectContaining({
              title: { tag: 'plain_text', content: 'Worked for 18s · 4 steps' }
            })
          }),
          {
            tag: 'markdown',
            content: 'Root cause: missing date filter on billing rollup.'
          },
          {
            tag: 'markdown',
            content: '<font color="grey">Scout</font>'
          }
        ]
      }
    })
    close()
  })

  it('keeps the newest 20 steps and persists the full step count past 20 actions into the done card', async () => {
    const { bridge, routed, owed, emitActivity, advanceNow, endTurn, raw, close } = setup({
      outcome: 'accepted'
    })
    await bridge.dispatchInbound(routed('om_msg_0001'))

    for (let i = 0; i < 24; i += 1) {
      advanceNow(100)
      emitActivity(`Reading file-${i}.ts`)
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    advanceNow(3_100)
    emitActivity('Reading file-24.ts')
    await vi.waitFor(() => expect(raw.patchCardMessage).toHaveBeenCalledTimes(1))

    expect(raw.patchCardMessage.mock.calls.at(-1)?.[1]).toEqual(
      expect.objectContaining({
        body: {
          elements: [
            expect.objectContaining({ tag: 'column_set' }),
            expect.objectContaining({
              tag: 'collapsible_panel',
              expanded: true,
              header: expect.objectContaining({
                title: { tag: 'plain_text', content: 'Steps (25)' }
              }),
              elements: [
                {
                  tag: 'markdown',
                  content: expect.stringMatching(
                    /^✓ Reading file-5\.ts[\s\S]*\n• \*\*Reading file-24\.ts\*\*$/
                  )
                }
              ]
            })
          ]
        }
      })
    )

    endTurn()
    owed.push({
      ...answeredRow(1, 'oc_dm'),
      fill: {
        outcome: 'answered',
        prose: 'Reviewed all 25 files.',
        answerDeliveryId: 'om_msg_0001',
        tookMs: 80_000,
        filledAt: 1_700_000_080_000
      }
    })
    await bridge.drainReplies(APP)

    expect(raw.patchCardMessage.mock.calls.at(-1)?.[1]).toEqual(
      expect.objectContaining({
        body: {
          elements: [
            expect.objectContaining({
              tag: 'collapsible_panel',
              expanded: false,
              header: expect.objectContaining({
                title: { tag: 'plain_text', content: 'Worked for 1m 20s · 25 steps' }
              })
            }),
            { tag: 'markdown', content: 'Reviewed all 25 files.' },
            { tag: 'markdown', content: '<font color="grey">Scout</font>' }
          ]
        }
      })
    )
    close()
  })

  it('flushes throttled activity at the end of the 3s window and cancels the timer on turn end or dispose', async () => {
    vi.useFakeTimers()
    try {
      const { bridge, routed, owed, emitActivity, advanceNow, endTurn, raw, close } = setup({
        outcome: 'accepted'
      })
      await bridge.dispatchInbound(routed('om_msg_0001'))

      // Two steps arrive within the initial 3s throttle window: neither patches immediately, one trailing timer schedules.
      advanceNow(1_000)
      emitActivity('Reading package.json')
      await vi.advanceTimersByTimeAsync(500)
      advanceNow(500)
      emitActivity('Running ls -la')
      await vi.advanceTimersByTimeAsync(1_400)
      expect(raw.patchCardMessage).not.toHaveBeenCalled()

      // At the end of the 3s window, a single trailing patch flushes both accumulated steps.
      advanceNow(1_500)
      await vi.advanceTimersByTimeAsync(150)
      expect(raw.patchCardMessage).toHaveBeenCalledTimes(1)
      expect(raw.patchCardMessage.mock.calls[0]?.[1]).toEqual(
        expect.objectContaining({
          config: expect.objectContaining({ summary: { content: 'Running ls -la' } }),
          body: {
            elements: [
              expect.objectContaining({ tag: 'column_set' }),
              expect.objectContaining({
                tag: 'collapsible_panel',
                expanded: true,
                header: expect.objectContaining({
                  title: { tag: 'plain_text', content: 'Steps (2)' }
                }),
                elements: [
                  {
                    tag: 'markdown',
                    content: '✓ Reading package.json\n• **Running ls -la**'
                  }
                ]
              })
            ]
          }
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

  it('settles superseded Stop cards after 230020 rate limits, concurrent activity patches, or permanent delete refusals', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    // 1. 230020 IM frequency limit during recall when B steers into A: card A stays pending and settles on B's claim.
    const rate = setup({ outcome: 'accepted', inTurn: true })
    await rate.bridge.dispatchInbound(rate.routed('om_msg_0001'))
    const rateLimitOnce = vi.spyOn(rate.raw, 'deleteMessage').mockRejectedValueOnce(
      new LarkApiError({
        httpStatus: 400,
        code: 230020,
        apiMessage: 'This operation triggers the frequency limit.',
        path: '/open-apis/im/v1/messages/om_card_1'
      })
    )
    await rate.bridge.dispatchInbound(rate.routed('om_msg_0002'))
    await vi.waitFor(() => expect(rateLimitOnce).toHaveBeenCalledTimes(1))
    expect(rate.store.listPendingStatusCards(APP).map((c) => c.messageId)).toContain('om_card_1')

    rate.owed.push(answeredRow(2, 'oc_dm'))
    await rate.bridge.drainReplies(APP)
    expect(rate.deleted).toContain('om_card_1')
    expect(rate.store.listPendingStatusCards(APP).map((c) => c.messageId)).not.toContain(
      'om_card_1'
    )
    rate.close()

    // 2. Permanent non-withdrawn delete refusal falls back to patching card A to strip its Stop button.
    const perm = setup({ outcome: 'accepted', inTurn: true })
    await perm.bridge.dispatchInbound(perm.routed('om_msg_0001'))
    vi.spyOn(perm.raw, 'deleteMessage').mockRejectedValueOnce(
      new LarkApiError({
        httpStatus: 400,
        code: 230009,
        apiMessage: 'Message has expired when recall message',
        path: '/open-apis/im/v1/messages/om_card_1'
      })
    )
    await perm.bridge.dispatchInbound(perm.routed('om_msg_0002'))
    await vi.waitFor(() => expect(perm.raw.patchCardMessage).toHaveBeenCalledTimes(1))
    expect(perm.raw.patchCardMessage).toHaveBeenCalledWith(
      'om_card_1',
      expect.objectContaining({ schema: '2.0' })
    )
    expect(JSON.stringify(perm.raw.patchCardMessage.mock.calls[0]?.[1])).not.toContain(
      '"tag":"button"'
    )
    expect(perm.store.listPendingStatusCards(APP).map((c) => c.messageId)).toEqual(['om_card_2'])
    perm.close()

    // 3. Recall waits for an in-flight live activity PATCH on card A before calling deleteMessage.
    const raced = setup({ outcome: 'accepted', inTurn: true })
    const order: string[] = []
    const patchGate = Promise.withResolvers<void>()
    vi.spyOn(raced.raw, 'patchCardMessage').mockImplementationOnce(async () => {
      order.push('patch:start')
      await patchGate.promise
      order.push('patch:end')
    })
    vi.spyOn(raced.raw, 'deleteMessage').mockImplementationOnce(async () => {
      order.push('delete')
    })
    await raced.bridge.dispatchInbound(raced.routed('om_msg_0001'))
    raced.advanceNow(10_000)
    raced.emitActivity('Running python3…')
    await vi.waitFor(() => expect(order).toEqual(['patch:start']))
    await raced.bridge.dispatchInbound(raced.routed('om_msg_0002'))
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(order).toEqual(['patch:start'])
    patchGate.resolve()
    await vi.waitFor(() => expect(order).toEqual(['patch:start', 'patch:end', 'delete']))
    raced.close()
  })
})
