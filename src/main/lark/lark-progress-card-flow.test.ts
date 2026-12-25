import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ConversationWatchListener } from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { ConnectorPromptCards } from '../external-conversations/connector-prompt-cards'
import { dispatchLarkActivityPatch } from './lark-activity-patch'
import { LarkBridge } from './lark-bridge'
import { larkConversationExternalId, larkReplyAccount } from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage, LarkRouter } from './lark-router'
import { LarkStateStore } from './lark-state-store'
import { patchLiveStatusCard } from './lark-status-card-patch'
import { createLarkTurnUi, releaseLarkTurn } from './lark-status-cards'

const APP = 'cli_a1b2c3d4e5f60001'

function setupFlow(store = new LarkStateStore(':memory:')) {
  let n = 0
  const raw = {
    addReaction: vi.fn(async () => ({ reactionId: 'r' })),
    deleteReaction: vi.fn(async () => {}),
    sendMessage: vi.fn(async (_input: { receiveId: string; content?: unknown }) => ({
      messageId: `om_card_${++n}`
    })),
    replyMessage: vi.fn(
      async (input: { messageId: string; replyInThread: boolean; content?: unknown }) => {
        const id = ++n
        return {
          messageId: `om_reply_${id}`,
          ...(input.replyInThread ? { threadId: `omt_thread_${id}` } : {})
        }
      }
    ),
    deleteMessage: vi.fn(async () => {}),
    patchCardMessage: vi.fn(async (_messageId: string, _card: unknown) => {}),
    uploadFile: vi.fn(async () => ({ fileKey: 'fk' }))
  }
  const listeners = new Set<ConversationWatchListener>()
  const linked = new Set<string>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double; LarkBridge only calls watch, linkedChat, start, send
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
    send: async () => ({ outcome: 'accepted' as const })
  } as unknown as ExternalConversationSeam
  const owed: JournalConnectorReplyRow[] = []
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
  let nowMs = 1_700_000_000_000
  let answers: string[] = []
  const bridge = new LarkBridge({
    seam: () => seam,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these tests never read the host
    host: () => ({}) as never,
    stateStore: store,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements every LarkRestClient method used here
    getClient: () => raw as unknown as LarkRestClient,
    listConnectedAppIds: () => [APP],
    getBotNameForApp: () => 'Atlas',
    getRouter: () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bridge only reads promptCards here
      ({ promptCards: new ConnectorPromptCards(() => '') }) as unknown as LarkRouter,
    replyJournal: () => journal,
    now: () => nowMs
  })
  const dmExternalId = larkConversationExternalId(APP, 'oc_dm')
  const emit = (event: Record<string, unknown>) => {
    for (const listener of listeners) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test event matches ConversationEvent fields read by LarkBridge
      listener(event as never)
    }
  }
  return {
    bridge,
    store,
    owed,
    raw,
    dmExternalId,
    dispatch: async (routed: LarkRoutedMessage) => {
      answers = [routed.event.messageId]
      await bridge.dispatchInbound(routed)
      const externalId = routed.isGroup
        ? larkConversationExternalId(APP, 'omt_thread_1')
        : dmExternalId
      emit({
        kind: 'turn-started',
        conversation: { source: 'lark', externalId },
        at: TURN,
        answers
      })
    },
    advanceNow: (ms: number) => {
      nowMs += ms
    },
    emitActivity: (
      text: string | undefined,
      steps?: { title: string; status: 'pending' | 'in_progress' | 'completed' }[],
      externalId = dmExternalId
    ) =>
      emit({
        kind: 'activity',
        conversation: { source: 'lark', externalId },
        answers,
        turnId: TURN,
        ...(text !== undefined ? { text } : {}),
        ...(steps !== undefined ? { steps } : {})
      }),
    endTurn: (externalId = dmExternalId) =>
      emit({
        kind: 'turn-ended',
        conversation: { source: 'lark', externalId },
        stateOnly: true,
        turnId: TURN,
        answers
      }),
    close: () => {
      bridge.stopWatching()
      store.close()
    }
  }
}

const TURN = 1_001

describe('Lark quiet progress card flows', () => {
  it('skips no-op activity patches when the rendered status line and plan did not change', async () => {
    vi.useFakeTimers()
    try {
      const { dispatch, emitActivity, advanceNow, raw, close } = setupFlow()
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dispatch reads only the fields set here
      const dmRouted = {
        app: { appId: APP },
        bot: makeTestBot({ id: 'bot-1', name: 'Atlas' }),
        event: {
          appId: APP,
          messageId: 'om_msg_0001',
          chatId: 'oc_dm',
          chatType: 'p2p',
          msgType: 'text',
          content: '',
          senderOpenId: 'ou_owner',
          senderType: 'user',
          mentions: []
        },
        text: 'Fix the typo in README.md',
        role: 'owner',
        isGroup: false,
        teammateContext: []
      } as unknown as LarkRoutedMessage
      await dispatch(dmRouted)

      // No text yet: the card already says so.
      advanceNow(3_500)
      emitActivity(undefined)
      await vi.advanceTimersByTimeAsync(0)
      expect(raw.patchCardMessage).not.toHaveBeenCalled()

      // First distinct activity patches once.
      emitActivity('Editing README.md')
      await vi.advanceTimersByTimeAsync(0)
      expect(raw.patchCardMessage).toHaveBeenCalledTimes(1)

      // Changing within the 3s throttle window and reverting to the rendered line cancels the trailing patch.
      advanceNow(1_000)
      emitActivity('Running tests')
      await vi.advanceTimersByTimeAsync(0)
      advanceNow(500)
      emitActivity('Editing README.md')
      await vi.advanceTimersByTimeAsync(0)
      advanceNow(2_000)
      await vi.advanceTimersByTimeAsync(2_000)
      expect(raw.patchCardMessage).toHaveBeenCalledTimes(1)

      // Repeating the exact same line past throttle also skips patching.
      advanceNow(3_500)
      emitActivity('Editing README.md')
      await vi.advanceTimersByTimeAsync(0)
      expect(raw.patchCardMessage).toHaveBeenCalledTimes(1)
      close()
    } finally {
      vi.useRealTimers()
    }
  })

  it('mints a group thread with Working… + Stop and settles to 1-line Done without retaining tool history', async () => {
    const { dispatch, bridge, owed, emitActivity, advanceNow, endTurn, raw, store, close } =
      setupFlow()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dispatch reads only the fields set here
    const groupRouted = {
      app: { appId: APP },
      bot: makeTestBot({ id: 'bot-1', name: 'Atlas' }),
      event: {
        appId: APP,
        messageId: 'om_group_root',
        chatId: 'oc_group_docs',
        chatType: 'group',
        msgType: 'text',
        content: '',
        senderOpenId: 'ou_maya',
        senderType: 'user',
        mentions: []
      },
      text: 'fix the typo in README.md',
      role: 'owner',
      isGroup: true,
      mentionedBot: true,
      teammateContext: []
    } as unknown as LarkRoutedMessage

    await store.setGroupReplyMode({ appId: APP, chatId: 'oc_group_docs' }, 'thread')
    await dispatch(groupRouted)

    expect(raw.replyMessage).toHaveBeenCalledTimes(1)
    expect(raw.replyMessage.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        messageId: 'om_group_root',
        replyInThread: true,
        content: expect.objectContaining({
          config: expect.objectContaining({
            summary: expect.objectContaining({ content: 'Working…' })
          })
        })
      })
    )
    expect(store.findThread(APP, { rootMessageId: 'om_group_root' })?.threadId).toBe('omt_thread_1')

    const groupExternalId = larkConversationExternalId(APP, 'omt_thread_1')
    const patchesBeforeActivity = raw.patchCardMessage.mock.calls.length
    advanceNow(3_500)
    emitActivity('Running pnpm docs:check --strict', undefined, groupExternalId)
    await vi.waitFor(() =>
      expect(raw.patchCardMessage).toHaveBeenCalledTimes(patchesBeforeActivity + 1)
    )
    expect(JSON.stringify(raw.patchCardMessage.mock.calls.at(-1)?.[1])).not.toContain(
      'collapsible_panel'
    )

    endTurn(groupExternalId)
    owed.push({
      account: larkReplyAccount(APP),
      deliveryId: 'om_group_root',
      conversation: { source: 'lark', externalId: groupExternalId },
      sessionId: 's1',
      epoch: 'e1',
      messageId: 'om_group_root',
      queued: false,
      fill: {
        outcome: 'answered',
        prose: 'Fixed the typo in README.md.',
        answerDeliveryId: 'om_group_root',
        tookMs: 42_000,
        filledAt: 1_700_000_042_000
      }
    })
    await bridge.drainReplies(APP)

    const settledCard = raw.patchCardMessage.mock.calls.at(-1)?.[1]
    expect(settledCard).toEqual({
      schema: '2.0',
      config: {
        wide_screen_mode: true,
        update_multi: true,
        width_mode: 'compact',
        summary: expect.objectContaining({ content: 'Done · 42s' })
      },
      body: {
        elements: [
          {
            tag: 'div',
            icon: { tag: 'standard_icon', token: 'yes_outlined', color: 'green' },
            text: expect.objectContaining({ tag: 'plain_text', content: 'Done · 42s', lines: 1 })
          }
        ]
      }
    })
    expect(JSON.stringify(settledCard)).not.toContain('docs:check')
    expect(raw.replyMessage).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(raw.replyMessage.mock.calls[1]?.[0]?.content)).toContain(
      'Fixed the typo in README.md.'
    )
    close()
  })

  it('settles a legacy saved pending status card containing old steps/stepCount fields without crashing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lark-legacy-state-'))
    const filePath = join(dir, 'lark-state.json')
    try {
      writeFileSync(
        filePath,
        JSON.stringify({
          version: 1,
          threads: [],
          seenPeople: [],
          seenMessages: [],
          pendingStatusCards: [
            {
              appId: APP,
              externalId: larkConversationExternalId(APP, 'oc_dm'),
              messageId: 'om_card_legacy',
              deliveryIds: ['om_msg_0001'],
              createdAt: 1_700_000_000_000,
              steps: [
                { title: 'Reading README.md', status: 'completed' },
                { title: 'Running git status', status: 'completed' }
              ],
              stepCount: 25,
              stepCountCapped: true
            }
          ]
        }),
        'utf8'
      )
      const persistedStore = new LarkStateStore(filePath, { persistDebounceMs: 10 })
      await persistedStore.load()
      expect(persistedStore.listPendingStatusCards(APP).map((c) => c.messageId)).toEqual([
        'om_card_legacy'
      ])

      const { bridge, owed, raw, dmExternalId, close } = setupFlow(persistedStore)
      owed.push({
        account: larkReplyAccount(APP),
        deliveryId: 'om_msg_0001',
        conversation: { source: 'lark', externalId: dmExternalId },
        sessionId: 's1',
        epoch: 'e1',
        messageId: 'om_msg_0001',
        queued: false,
        fill: {
          outcome: 'answered',
          prose: 'Legacy turn answer.',
          answerDeliveryId: 'om_msg_0001',
          tookMs: 14_000,
          filledAt: 1_700_000_014_000
        }
      })
      await bridge.drainReplies(APP)

      expect(raw.patchCardMessage).toHaveBeenCalledWith('om_card_legacy', {
        schema: '2.0',
        config: {
          wide_screen_mode: true,
          update_multi: true,
          width_mode: 'compact',
          summary: expect.objectContaining({ content: 'Done · 14s' })
        },
        body: {
          elements: [
            {
              tag: 'div',
              icon: { tag: 'standard_icon', token: 'yes_outlined', color: 'green' },
              text: expect.objectContaining({ tag: 'plain_text', content: 'Done · 14s', lines: 1 })
            }
          ]
        }
      })
      expect(raw.sendMessage).toHaveBeenCalledTimes(1)
      expect(JSON.stringify(raw.sendMessage.mock.calls[0]?.[0]?.content)).toContain(
        'Legacy turn answer.'
      )
      close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('re-sends a failed activity patch on the next identical event', async () => {
    const { dispatch, emitActivity, advanceNow, raw, close } = setupFlow()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dispatch reads only the fields set here
    const dmRouted = {
      app: { appId: APP },
      bot: makeTestBot({ id: 'bot-1', name: 'Atlas' }),
      event: {
        appId: APP,
        messageId: 'om_msg_retry',
        chatId: 'oc_dm',
        chatType: 'p2p',
        msgType: 'text',
        content: '',
        senderOpenId: 'ou_owner',
        senderType: 'user',
        mentions: []
      },
      text: 'Audit docs',
      role: 'owner',
      isGroup: false,
      teammateContext: []
    } as unknown as LarkRoutedMessage
    await dispatch(dmRouted)

    advanceNow(3_500)
    emitActivity('Editing README.md', [
      { title: 'Step 1', status: 'completed' },
      { title: 'Step 2', status: 'in_progress' },
      { title: 'Step 3', status: 'pending' }
    ])
    await vi.waitFor(() => expect(raw.patchCardMessage).toHaveBeenCalledTimes(1))

    // Next plan update hits a rate limit and fails; the card still shows Step 2.
    raw.patchCardMessage.mockRejectedValueOnce(new Error('429 rate limited'))
    const step3Plan = [
      { title: 'Step 1', status: 'completed' as const },
      { title: 'Step 2', status: 'completed' as const },
      { title: 'Step 3', status: 'in_progress' as const }
    ]
    advanceNow(3_500)
    emitActivity('Editing README.md', step3Plan)
    await vi.waitFor(() => expect(raw.patchCardMessage).toHaveBeenCalledTimes(2))

    // Identical event arrives again: because the failed patch was not recorded, it re-sends now.
    advanceNow(3_500)
    emitActivity('Editing README.md', step3Plan)
    await vi.waitFor(() => expect(raw.patchCardMessage).toHaveBeenCalledTimes(3))
    expect(JSON.stringify(raw.patchCardMessage.mock.calls[2]?.[1])).toContain('▸ **Step 3**')

    // Once that patch succeeded, a subsequent identical event is skipped.
    advanceNow(3_500)
    emitActivity('Editing README.md', step3Plan)
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(raw.patchCardMessage).toHaveBeenCalledTimes(3)
    close()
  })

  it('preserves lastPatchedKey on takeover of an already-patched card and patches unknown-key cards once', async () => {
    const store = new LarkStateStore(':memory:')
    let n = 0
    const raw = {
      sendMessage: vi.fn(async () => ({ messageId: `om_card_${++n}` })),
      patchCardMessage: vi.fn(async (_messageId: string, _card: unknown) => {}),
      deleteMessage: vi.fn(async () => {})
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements the LarkRestClient methods used here
    const client = raw as unknown as LarkRestClient
    let nowMs = 1_700_000_000_000
    const turnUi = createLarkTurnUi({
      stateStore: store,
      getClient: () => client,
      replyInThreadDisabled: new Set(),
      now: () => nowMs,
      patchThrottleMs: 3_000
    })
    const externalId = larkConversationExternalId(APP, 'oc_dm')
    const baseMeta = {
      appId: APP,
      botName: 'Atlas',
      chatId: 'oc_dm',
      isGroup: false,
      inboundMessageId: 'om_in_1'
    }
    const running = await turnUi.open({
      accountId: APP,
      externalId,
      deliveryId: 'om_in_1',
      meta: { ...baseMeta }
    })
    const released = await turnUi.open({
      accountId: APP,
      externalId,
      deliveryId: 'om_in_2',
      meta: { ...baseMeta, inboundMessageId: 'om_in_2' }
    })

    // Patch the released slot's card to "Editing X" before takeover.
    nowMs += 3_500
    await dispatchLarkActivityPatch({
      turns: turnUi.turns,
      externalId,
      event: { text: 'Editing X' },
      now: () => nowMs,
      patchThrottleMs: 3_000,
      getClient: () => client,
      isWatching: () => true,
      patchCard: (c, id, msgId, card) => patchLiveStatusCard(c, store, id, msgId, card)
    })
    expect(raw.patchCardMessage).toHaveBeenCalledTimes(1)
    expect(released.meta.lastPatchedKey).toBe('Editing X\0')

    // Running turn (no currentActivity) takes over om_card_2: an empty event must patch "Editing X" -> "Working…".
    await releaseLarkTurn(turnUi, externalId, released, true)
    expect(running.statusRef).toBe('om_card_2')
    expect(running.meta.lastPatchedKey).toBe('Editing X\0')

    nowMs += 3_500
    await dispatchLarkActivityPatch({
      turns: turnUi.turns,
      externalId,
      event: {},
      now: () => nowMs,
      patchThrottleMs: 3_000,
      getClient: () => client,
      isWatching: () => true,
      patchCard: (c, id, msgId, card) => patchLiveStatusCard(c, store, id, msgId, card)
    })
    expect(raw.patchCardMessage).toHaveBeenCalledTimes(2)
    expect(raw.patchCardMessage.mock.calls[1]?.slice(0, 2)).toEqual([
      'om_card_2',
      expect.objectContaining({
        config: expect.objectContaining({
          summary: expect.objectContaining({ content: 'Working…' })
        })
      })
    ])

    // A restored/external card with unknown lastPatchedKey (undefined) always patches once even for "Working…".
    const restoredExtId = larkConversationExternalId(APP, 'oc_dm_restored')
    await turnUi.open({
      accountId: APP,
      externalId: restoredExtId,
      deliveryId: 'om_in_3',
      existingStatusRef: 'om_card_restored',
      meta: { ...baseMeta, chatId: 'oc_dm_restored', inboundMessageId: 'om_in_3' }
    })
    nowMs += 3_500
    await dispatchLarkActivityPatch({
      turns: turnUi.turns,
      externalId: restoredExtId,
      event: { text: 'Working…' },
      now: () => nowMs,
      patchThrottleMs: 3_000,
      getClient: () => client,
      isWatching: () => true,
      patchCard: (c, id, msgId, card) => patchLiveStatusCard(c, store, id, msgId, card)
    })
    expect(raw.patchCardMessage).toHaveBeenCalledTimes(3)
    expect(raw.patchCardMessage.mock.calls[2]?.[0]).toBe('om_card_restored')

    nowMs += 3_500
    await dispatchLarkActivityPatch({
      turns: turnUi.turns,
      externalId: restoredExtId,
      event: { text: 'Working…' },
      now: () => nowMs,
      patchThrottleMs: 3_000,
      getClient: () => client,
      isWatching: () => true,
      patchCard: (c, id, msgId, card) => patchLiveStatusCard(c, store, id, msgId, card)
    })
    expect(raw.patchCardMessage).toHaveBeenCalledTimes(3)
    store.close()
  })

  it('posts a Stopped card when there is no status card to patch', async () => {
    const { bridge, owed, raw, dmExternalId, close } = setupFlow()
    owed.push({
      account: larkReplyAccount(APP),
      deliveryId: 'om_msg_nocard',
      conversation: { source: 'lark', externalId: dmExternalId },
      sessionId: 's1',
      epoch: 'e1',
      messageId: 'om_msg_nocard',
      queued: false,
      fill: {
        outcome: 'cancelled',
        answerDeliveryId: 'om_msg_nocard',
        filledAt: 1_700_000_018_000
      }
    })
    await bridge.drainReplies(APP)

    expect(raw.patchCardMessage).not.toHaveBeenCalled()
    expect(raw.sendMessage).toHaveBeenCalledTimes(1)
    expect(raw.sendMessage.mock.calls[0]?.[0]?.content).toEqual({
      schema: '2.0',
      config: {
        wide_screen_mode: true,
        update_multi: true,
        width_mode: 'compact',
        summary: expect.objectContaining({ content: 'Stopped' })
      },
      body: {
        elements: [
          {
            tag: 'div',
            icon: { tag: 'standard_icon', token: 'stop_outlined', color: 'grey' },
            text: expect.objectContaining({ tag: 'plain_text', content: 'Stopped', lines: 1 })
          }
        ]
      }
    })
    expect(JSON.stringify(raw.sendMessage.mock.calls[0]?.[0]?.content)).not.toContain(
      'Stopped on Orca.'
    )
    close()
  })

  it('restores A when activity goes A -> B (in flight) -> A instead of dropping the final A', async () => {
    vi.useFakeTimers()
    try {
      const { dispatch, emitActivity, advanceNow, raw, close } = setupFlow()
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dispatch reads only the fields set here
      const dmRouted = {
        app: { appId: APP },
        bot: makeTestBot({ id: 'bot-1', name: 'Atlas' }),
        event: {
          appId: APP,
          messageId: 'om_msg_aba',
          chatId: 'oc_dm',
          chatType: 'p2p',
          msgType: 'text',
          content: '',
          senderOpenId: 'ou_owner',
          senderType: 'user',
          mentions: []
        },
        text: 'Fix README.md',
        role: 'owner',
        isGroup: false,
        teammateContext: []
      } as unknown as LarkRoutedMessage
      await dispatch(dmRouted)

      // Patch 1: card reaches A ("Editing README.md").
      advanceNow(3_500)
      emitActivity('Editing README.md')
      await vi.advanceTimersByTimeAsync(0)
      expect(raw.patchCardMessage).toHaveBeenCalledTimes(1)

      // Patch 2: B ("Running tests") starts and stays in flight while A arrives again.
      const patchBGate = Promise.withResolvers<void>()
      raw.patchCardMessage.mockImplementationOnce(async () => {
        await patchBGate.promise
      })
      advanceNow(3_500)
      emitActivity('Running tests')
      await vi.advanceTimersByTimeAsync(0)
      expect(raw.patchCardMessage).toHaveBeenCalledTimes(2)

      advanceNow(500)
      emitActivity('Editing README.md')
      await vi.advanceTimersByTimeAsync(0)

      // B finishes; trailing flush must restore A rather than leaving the card on B.
      patchBGate.resolve()
      await vi.advanceTimersByTimeAsync(0)
      advanceNow(3_000)
      await vi.advanceTimersByTimeAsync(3_000)

      expect(raw.patchCardMessage).toHaveBeenCalledTimes(3)
      expect(raw.patchCardMessage.mock.calls[2]?.[1]).toEqual(
        expect.objectContaining({
          config: expect.objectContaining({ summary: { content: 'Editing README.md' } })
        })
      )
      close()
    } finally {
      vi.useRealTimers()
    }
  })

  it('treats lastPatchedKey as unknown on takeover when the released slot has a patch in flight', async () => {
    const store = new LarkStateStore(':memory:')
    let n = 0
    const raw = {
      sendMessage: vi.fn(async () => ({ messageId: `om_card_${++n}` })),
      patchCardMessage: vi.fn(async (_messageId: string, _card: unknown) => {}),
      deleteMessage: vi.fn(async () => {})
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements the LarkRestClient methods used here
    const client = raw as unknown as LarkRestClient
    let nowMs = 1_700_000_000_000
    const turnUi = createLarkTurnUi({
      stateStore: store,
      getClient: () => client,
      replyInThreadDisabled: new Set(),
      now: () => nowMs,
      patchThrottleMs: 3_000
    })
    const externalId = larkConversationExternalId(APP, 'oc_dm_inflight')
    const baseMeta = {
      appId: APP,
      botName: 'Atlas',
      chatId: 'oc_dm_inflight',
      isGroup: false,
      inboundMessageId: 'om_in_1'
    }
    const running = await turnUi.open({
      accountId: APP,
      externalId,
      deliveryId: 'om_in_1',
      meta: { ...baseMeta }
    })
    const released = await turnUi.open({
      accountId: APP,
      externalId,
      deliveryId: 'om_in_2',
      meta: { ...baseMeta, inboundMessageId: 'om_in_2' }
    })

    // Released slot caches Working… and starts an "Editing X" PATCH that is still in flight during takeover.
    const inFlightGate = Promise.withResolvers<void>()
    raw.patchCardMessage.mockImplementationOnce(async () => {
      await inFlightGate.promise
    })
    nowMs += 3_500
    const pendingPatch = dispatchLarkActivityPatch({
      turns: turnUi.turns,
      externalId,
      event: { text: 'Editing X' },
      now: () => nowMs,
      patchThrottleMs: 3_000,
      getClient: () => client,
      isWatching: () => true,
      patchCard: (c, id, msgId, card) => patchLiveStatusCard(c, store, id, msgId, card)
    })
    await vi.waitFor(() => expect(raw.patchCardMessage).toHaveBeenCalledTimes(1))

    await releaseLarkTurn(turnUi, externalId, released, true)
    expect(running.statusRef).toBe('om_card_2')
    expect(running.meta.lastPatchedKey).toBeUndefined()

    // In-flight "Editing X" patch completes onto om_card_2; running's next empty activity must still patch back to Working….
    inFlightGate.resolve()
    await pendingPatch

    nowMs += 3_500
    await dispatchLarkActivityPatch({
      turns: turnUi.turns,
      externalId,
      event: {},
      now: () => nowMs,
      patchThrottleMs: 3_000,
      getClient: () => client,
      isWatching: () => true,
      patchCard: (c, id, msgId, card) => patchLiveStatusCard(c, store, id, msgId, card)
    })
    expect(raw.patchCardMessage).toHaveBeenCalledTimes(2)
    expect(raw.patchCardMessage.mock.calls[1]?.slice(0, 2)).toEqual([
      'om_card_2',
      expect.objectContaining({
        config: expect.objectContaining({
          summary: expect.objectContaining({ content: 'Working…' })
        })
      })
    ])
    store.close()
  })
})
