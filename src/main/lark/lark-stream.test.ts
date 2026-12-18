import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ImStreamJournal } from '../im-stream/im-stream-delivery-turn'
import { LarkBridge } from './lark-bridge'
import { larkConversationExternalId, larkReplyAccount } from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import { LarkStateStore } from './lark-state-store'
import { LarkStream } from './lark-stream'
import type { LarkRoutedMessage, LarkRouter } from './lark-router'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { buildLarkLiveCard, mergeLarkProcessWorkSummary } from './lark-stream-cards'
import { buildSettledStatusCard } from './lark-cards'
import { EMPTY_IM_TURN_VIEW, readImTurnView } from '../im-stream/im-stream-turn-view'
import { LarkApiError } from './lark-http-transport'

const APP = 'cli_a1b2c3d4e5f60001'
const DELIVERY = 'om_msg_0001'
const CARD = 'om_card_1'
const EXTERNAL = larkConversationExternalId(APP, 'oc_dm')
const TURN = 'turn-1'

let seq = 0
const row = (itemId: string, body: unknown, extra: Record<string, unknown> = {}) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: journal rows with only the fields these readers read
  ({
    itemId,
    revision: 1,
    sequence: ++seq,
    observedAt: seq,
    body,
    ...extra
  }) as AgentJournalRenderItem

function sendTurnJournal(openerId: string) {
  const scope = { kind: 'turn' as const, turnItemId: TURN }
  const items = [
    row(
      openerId,
      {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'run tests' }],
        connectorDelivery: {
          account: larkReplyAccount(APP),
          conversation: { source: 'lark', externalId: EXTERNAL },
          deliveryId: DELIVERY
        }
      },
      { turnScope: scope }
    ),
    row(TURN, { kind: 'turn', turnId: 'provider-turn-1', state: 'running', userItemId: openerId }),
    row(
      'reason-1',
      {
        kind: 'message',
        role: 'reasoning',
        blocks: [{ type: 'text', text: 'checking the suite' }]
      },
      { turnScope: scope }
    ),
    row(
      'tool-1',
      { kind: 'tool-call', name: 'Bash', input: { command: 'pnpm test' }, state: 'running' },
      { turnScope: scope }
    ),
    row(
      'assistant-1',
      {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text: 'answer so far' }]
      },
      { turnScope: scope }
    )
  ]
  const opener = items[0]!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields structuredAgentSessionSendTurn reads
  const submissions = [
    {
      clientMessageId: DELIVERY,
      origin: 'client',
      source: { kind: 'user' },
      dispatchState: 'accepted',
      payloadFingerprint: 'fp-1',
      answeredInTurn: { turnItemId: TURN, via: 'start' }
    }
  ] as unknown as AgentJournalSubmission[]
  return { items, submissions, opener }
}

function fakeJournal(): { journal: ImStreamJournal; observers: Set<() => void>; reads?: unknown } {
  const observers = new Set<() => void>()
  const openerId = agentJournalSubmissionKey(DELIVERY)
  const journalData = sendTurnJournal(openerId)
  const reads = {
    operationWindow: async () => ({
      snapshot: {
        sessionId: 'sess-1',
        items: journalData.items,
        submissions: journalData.submissions,
        cursor: { epoch: 'e1', sequence: seq }
      },
      complete: false
    }),
    canonicalItemId: async (id: string) => id,
    item: async (id: string) => (id === openerId ? journalData.opener : null)
  }
  const journal: ImStreamJournal = {
    observeJournalPublications: (_sessionId, observer) => {
      observers.add(observer)
      return () => observers.delete(observer)
    },
    journalReads: async () => reads
  }
  return { journal, observers }
}

describe('LarkStream live card', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('patches the delivery card with thinking, tool steps and the answer so far', async () => {
    const store = new LarkStateStore(':memory:')
    store.upsertPendingStatusCard({
      appId: APP,
      externalId: EXTERNAL,
      messageId: CARD,
      deliveryIds: [DELIVERY],
      createdAt: 1
    })
    const patch = vi.fn(async (_messageId: string, _card: unknown) => undefined)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stream only calls patchCardMessage
    const client = { patchCardMessage: patch } as unknown as LarkRestClient
    const { journal } = fakeJournal()
    const stream = new LarkStream({
      stateStore: store,
      getClient: () => client,
      getBotNameForApp: () => 'Scout',
      journal: () => journal
    })

    stream.watch('sess-1', APP)
    await vi.waitFor(() => expect(patch).toHaveBeenCalled(), { timeout: 4000 })

    expect(patch).toHaveBeenCalledWith(CARD, expect.objectContaining({ schema: '2.0' }))
    const card = JSON.stringify(patch.mock.calls.at(-1)![1])
    expect(card).toContain('checking the suite')
    expect(card).toContain('pnpm test')
    expect(card).toContain('answer so far')
    expect(card).toContain('"tag":"button"')

    await stream.finish(APP, [DELIVERY])
    expect(stream.isStreaming(APP, CARD)).toBe(false)
    stream.stop()
    store.close()
  })

  it('reports a fallback when card edits are refused or lack permission', async () => {
    const store = new LarkStateStore(':memory:')
    store.upsertPendingStatusCard({
      appId: APP,
      externalId: EXTERNAL,
      messageId: CARD,
      deliveryIds: [DELIVERY],
      createdAt: 1
    })
    const patch = vi.fn(async () => {
      throw new LarkApiError({
        httpStatus: 400,
        code: 99991672,
        apiMessage: 'Access denied. One of the following scopes is required: [im:message:update].',
        path: '/open-apis/im/v1/messages/om_card_1'
      })
    })
    const reply = vi.fn(async () => ({ messageId: 'om_notice' }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double calling only card and reply methods
    const client = { patchCardMessage: patch, replyMessage: reply } as unknown as LarkRestClient
    const { journal } = fakeJournal()
    const onStreamingChanged = vi.fn()
    const stream = new LarkStream({
      stateStore: store,
      getClient: () => client,
      getBotNameForApp: () => 'Scout',
      journal: () => journal,
      onStreamingChanged
    })

    stream.watch('sess-1', APP)
    await vi.waitFor(
      () =>
        expect(onStreamingChanged).toHaveBeenLastCalledWith(
          APP,
          expect.objectContaining({
            mode: 'fallback',
            reason: 'permission',
            missing: ['im:message:update']
          })
        ),
      { timeout: 4000 }
    )
    expect(reply).toHaveBeenCalledWith(
      expect.objectContaining({ messageId: DELIVERY, msgType: 'text' })
    )
    stream.stop()
    store.close()
  })
})

describe('Lark stream cards', () => {
  const process = {
    thinking: 'checking the tests',
    steps: [{ name: 'Bash', summary: 'Bash · pnpm test', state: 'done' as const }]
  }

  it('folds the process panel away in the final status card', () => {
    const workSummary = mergeLarkProcessWorkSummary(undefined, process)
    const card = JSON.stringify(
      buildSettledStatusCard({
        kind: 'done',
        steps: workSummary?.steps,
        thinking: workSummary?.thinking,
        tookMs: 3_000,
        footerText: 'Scout'
      })
    )
    expect(card).toContain('collapsible_panel')
    expect(card).toContain('"expanded":false')
    expect(card).toContain('checking the tests')
    expect(card).toContain('Bash · pnpm test')
    expect(card).toContain('Worked for 3s · 1 step')
    expect(card).not.toContain('"tag":"button"')
  })

  it('keeps the recorded plan steps when adding journal steps', () => {
    const workSummary = mergeLarkProcessWorkSummary(
      {
        steps: [
          { title: 'Inspect billing query', status: 'completed' as const },
          { title: 'Bash · pnpm test', status: 'completed' as const }
        ]
      },
      process
    )
    expect(workSummary?.steps.map((step) => step.title)).toEqual([
      'Inspect billing query',
      'Bash · pnpm test'
    ])
    expect(workSummary?.thinking).toBe('checking the tests')
  })

  it('reads the thinking, steps and answer for the final card', async () => {
    const { journal } = fakeJournal()
    const view = await readImTurnView(await journal.journalReads('sess-1'), DELIVERY)
    expect(view.thinking).toBe('checking the suite')
    expect(view.steps[0]?.summary).toContain('pnpm test')
    expect(view.answer).toBe('answer so far')
  })

  it('keeps the process panel open and a Stop button on the live card', () => {
    const card = JSON.stringify(
      buildLarkLiveCard({
        view: { ...EMPTY_IM_TURN_VIEW, phase: 'running', ...process, answer: 'Working on it' },
        botName: 'Scout',
        canStop: true,
        stopValue: { action: 'stop', externalId: EXTERNAL }
      })
    )
    expect(card).toContain('"expanded":true')
    expect(card).toContain('Working on it')
    expect(card).toContain('"tag":"button"')
    expect(card).toContain('"action":"stop"')
  })
})

describe('LarkBridge streaming integration', () => {
  it('streams the live card, then folds the process into the final answer card', async () => {
    const store = new LarkStateStore(':memory:')
    const { journal } = fakeJournal()
    const owed: JournalConnectorReplyRow[] = []
    const sent = new Set<string>()
    const replyJournal: ConnectorReplyJournal = {
      read: async () => [],
      readOwed: async (account, after, limit) =>
        owed
          .filter((row) => row.account === account && !sent.has(row.deliveryId))
          .filter((row) => after === null || row.deliveryId > after)
          .slice(0, limit),
      fillOutcomes: async () => true,
      sent: async (keys) => {
        keys.forEach((key) => sent.add(key.deliveryId))
      }
    }
    let n = 0
    const patch = vi.fn(async (_messageId: string, _card: unknown) => undefined)
    const raw = {
      addReaction: vi.fn(async () => ({ reactionId: 'r' })),
      sendMessage: vi.fn(async () => {
        n += 1
        return { messageId: `om_card_${n}` }
      }),
      replyMessage: vi.fn(async () => {
        n += 1
        return { messageId: `om_reply_${n}` }
      }),
      patchCardMessage: patch,
      deleteMessage: vi.fn(async () => undefined),
      deleteReaction: vi.fn(async () => undefined)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double calling only the client methods above
    const client = raw as unknown as LarkRestClient
    const linked = new Set<string>()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double; the bridge calls watch, linkedChat, start and send
    const seam = {
      watch: () => () => undefined,
      linkedChat: (key: { externalId: string }) =>
        linked.has(key.externalId) ? { sessionId: 'sess-1' } : null,
      start: async (_h: unknown, key: { externalId: string }) => {
        linked.add(key.externalId)
        return { initial: { outcome: 'accepted' } }
      },
      send: async () => ({ outcome: 'accepted' })
    } as unknown as ExternalConversationSeam
    const bridge = new LarkBridge({
      seam: () => seam,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these tests never read the host
      host: () => ({}) as never,
      stateStore: store,
      getClient: () => client,
      listConnectedAppIds: () => [APP],
      getBotNameForApp: () => 'Scout',
      getRouter: () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no prompt event reaches the router here
        ({}) as unknown as LarkRouter,
      replyJournal: () => replyJournal,
      journal: () => journal
    })
    const bot = makeTestBot({ id: 'bot-1', name: 'Scout' })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: dispatch reads only the fields set here
    const routed = {
      app: { appId: APP },
      bot,
      event: {
        appId: APP,
        messageId: DELIVERY,
        chatId: 'oc_dm',
        chatType: 'p2p',
        msgType: 'text',
        content: '',
        senderOpenId: 'ou_owner',
        senderType: 'user',
        mentions: []
      },
      text: 'run tests',
      role: 'owner',
      isGroup: false,
      teammateContext: []
    } as unknown as LarkRoutedMessage

    await bridge.dispatchInbound(routed)
    await vi.waitFor(() => expect(patch).toHaveBeenCalled(), { timeout: 4000 })
    const live = JSON.stringify(patch.mock.calls.at(-1)![1])
    expect(live).toContain('checking the suite')
    expect(live).toContain('pnpm test')
    expect(live).toContain('answer so far')

    owed.push({
      account: larkReplyAccount(APP),
      deliveryId: DELIVERY,
      conversation: { source: 'lark', externalId: EXTERNAL },
      sessionId: 'sess-1',
      epoch: 'e1',
      messageId: DELIVERY,
      queued: false,
      fill: {
        outcome: 'answered',
        prose: 'final answer',
        answerDeliveryId: DELIVERY,
        filledAt: 1
      }
    })
    await bridge.drainReplies(APP)
    const final = JSON.stringify(patch.mock.calls.at(-1)![1])
    expect(final).not.toContain('final answer')
    expect(final).toContain('"expanded":false')
    expect(final).toContain('checking the suite')
    expect(final).not.toContain('"tag":"button"')
    expect(JSON.stringify(raw.sendMessage.mock.calls)).toContain('final answer')

    // A late live frame cannot overwrite the folded final status card.
    const finalPatches = patch.mock.calls.length
    await new Promise((resolve) => setTimeout(resolve, 1200))
    expect(patch.mock.calls.length).toBe(finalPatches)

    bridge.stopWatching()
    store.close()
  })
})
