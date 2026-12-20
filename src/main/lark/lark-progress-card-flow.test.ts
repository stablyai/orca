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
import { LarkBridge } from './lark-bridge'
import { larkConversationExternalId, larkReplyAccount } from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage, LarkRouter } from './lark-router'
import { LarkStateStore } from './lark-state-store'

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
        ...(text !== undefined ? { text } : {}),
        ...(steps !== undefined ? { steps } : {})
      }),
    endTurn: (externalId = dmExternalId) =>
      emit({ kind: 'turn-ended', conversation: { source: 'lark', externalId }, stateOnly: true }),
    close: () => {
      bridge.stopWatching()
      store.close()
    }
  }
}

describe('Lark quiet progress card flows', () => {
  it('skips no-op activity patches when the rendered status line and plan did not change', async () => {
    vi.useFakeTimers()
    try {
      const { bridge, emitActivity, advanceNow, raw, close } = setupFlow()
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
      await bridge.dispatchInbound(dmRouted)

      // Repeating initial "Working…" (or empty text) skips patching.
      advanceNow(3_500)
      emitActivity('Working…')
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
    const { bridge, owed, emitActivity, advanceNow, endTurn, raw, store, close } = setupFlow()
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

    await bridge.dispatchInbound(groupRouted)

    expect(raw.replyMessage).toHaveBeenCalledTimes(1)
    expect(raw.replyMessage.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        messageId: 'om_group_root',
        replyInThread: true,
        content: expect.objectContaining({
          config: expect.objectContaining({ summary: { content: 'Working…' } })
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
        summary: { content: 'Done · 42s' }
      },
      body: {
        elements: [
          {
            tag: 'div',
            icon: { tag: 'standard_icon', token: 'yes_outlined', color: 'green' },
            text: { tag: 'plain_text', content: 'Done · 42s', lines: 1 }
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
          summary: { content: 'Done · 14s' }
        },
        body: {
          elements: [
            {
              tag: 'div',
              icon: { tag: 'standard_icon', token: 'yes_outlined', color: 'green' },
              text: { tag: 'plain_text', content: 'Done · 14s', lines: 1 }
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
})
