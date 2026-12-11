import { createElement, useMemo } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../src/shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../src/shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentSessionHistoryPage,
  AgentSessionHistoryRequest,
  AgentSessionHistoryResult,
  AgentSessionSubscribeEvent
} from '../../../src/shared/agent-session/agent-session-wire'
import { reduceStructuredAgentSession } from '../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import { createBotGroupJournalIndexer } from '../../../src/shared/bots/bot-group'
import { structuredAgentTurnAnchors } from '../../../src/shared/native-chat/transcript/turns/native-chat-turn-membership'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'
import { useMobileStructuredAgentState } from '../session/native-chat/agent-session/use-mobile-structured-agent-state'
import { useMobileBotGroupHistoryPaging } from './use-mobile-bot-group-history-paging'

vi.mock('../session/native-chat/transcript/persistence/use-stored-chat-transcript', () => ({
  useStoredChatTranscript: () => false
}))
vi.mock(
  '../session/native-chat/transcript/persistence/mobile-native-chat-transcript-writer',
  () => ({
    reduceStructuredChatState: reduceStructuredAgentSession,
    noteChatTranscript: () => {},
    storedStructuredSessionState: () => null,
    storedStructuredCopy: () => null,
    unconfirmedStructuredStateSavedAt: () => null
  })
)
vi.mock('../query/host-request-stall', () => ({
  trackHostRequest: (_client: unknown, pending: Promise<unknown>) => pending
}))

const EPOCH = 'epoch-mobile-1'
const NO_QUEUED_IDS: readonly string[] = []

function isEarlierOperationsCall(value: unknown): value is EarlierOperationsCall {
  return (
    typeof value === 'object' &&
    value !== null &&
    'sessionId' in value &&
    typeof value.sessionId === 'string' &&
    'operationIds' in value &&
    Array.isArray(value.operationIds) &&
    'beforeSequence' in value &&
    typeof value.beforeSequence === 'number'
  )
}

function isHistoryRequest(value: unknown): value is AgentSessionHistoryRequest {
  return typeof value === 'object' && value !== null && 'sessionId' in value && 'direction' in value
}

type SyntheticJournal = {
  items: AgentJournalRenderItem[]
  submissions: AgentJournalSubmission[]
}

/** Builds a 4-turn (100-row) journal where turn 1 was queued under `queued-op-1` and dequeued as `send-1`. */
function buildQueuedOwnerJournal(): SyntheticJournal {
  const items: AgentJournalRenderItem[] = []
  const submissions: AgentJournalSubmission[] = []
  let sequence = 1
  for (let turn = 1; turn <= 4; turn += 1) {
    const clientMessageId = turn === 1 ? 'send-1' : `op-${turn}`
    const queuedMessageId = turn === 1 ? 'queued-op-1' : undefined
    const turnItemId = `turn-${turn}`
    const promptItemId = agentJournalSubmissionKey(clientMessageId)
    const startedAt = 10_000 + turn * 1_000
    items.push({
      itemId: turnItemId,
      revision: 1,
      sequence: sequence++,
      observedAt: startedAt,
      body: {
        kind: 'turn',
        turnId: turnItemId,
        state: 'completed',
        userItemId: promptItemId,
        startedAt,
        outcome: 'success',
        completedAt: startedAt + 500
      }
    })
    items.push({
      itemId: promptItemId,
      revision: 1,
      sequence: sequence++,
      observedAt: startedAt + 1,
      turnScope: { kind: 'turn', turnItemId },
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: `Prompt ${turn}` }]
      }
    })
    for (let step = 1; step <= 22; step += 1) {
      items.push({
        itemId: `turn-${turn}-step-${step}`,
        revision: 1,
        sequence: sequence++,
        observedAt: startedAt + 1 + step,
        turnScope: { kind: 'turn', turnItemId },
        body: {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: `Turn ${turn} step ${step}` }]
        }
      })
    }
    items.push({
      itemId: `turn-${turn}-reply`,
      revision: 1,
      sequence: sequence++,
      observedAt: startedAt + 500,
      turnScope: { kind: 'turn', turnItemId },
      body: {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text: `Reply for ${queuedMessageId ?? clientMessageId}` }]
      }
    })
    submissions.push({
      clientMessageId,
      ...(queuedMessageId ? { queuedMessageId } : {}),
      fence: 1,
      payloadFingerprint: `fp-${clientMessageId}`,
      dispatchState: 'accepted',
      providerItemId: promptItemId,
      reason: null,
      submittedAt: startedAt,
      resolvedAt: startedAt + 1
    })
  }
  return { items, submissions }
}

function pageForSlice(
  sessionId: string,
  journal: SyntheticJournal,
  slice: AgentJournalRenderItem[],
  direction: 'tail' | 'before',
  hasOlder: boolean
): AgentSessionHistoryPage {
  const itemIds = new Set(slice.map((item) => item.itemId))
  // Mirrors host buildAgentSessionHistoryPage: only submissions whose opener item is on the page.
  const submissions = journal.submissions.filter((sub) =>
    itemIds.has(agentJournalSubmissionKey(sub.clientMessageId))
  )
  const head = journal.items.at(-1)!
  const oldest = slice[0]
  const newest = slice.at(-1)
  return {
    sessionId,
    epoch: EPOCH,
    fence: 1,
    direction,
    items: slice,
    removedItemIds: [],
    submissions,
    window: {
      oldest: oldest ? { epoch: EPOCH, sequence: oldest.sequence } : null,
      newest: newest ? { epoch: EPOCH, sequence: newest.sequence } : null,
      nextCursor: oldest
        ? { epoch: EPOCH, sequence: oldest.sequence }
        : { epoch: EPOCH, sequence: 0 }
    },
    liveCursor: { epoch: EPOCH, sequence: head.sequence },
    hasOlder,
    hasNewer: direction === 'before',
    latestTurn: null,
    working: false
  }
}

type EarlierOperationsCall = {
  sessionId: string
  operationIds: string[]
  beforeSequence: number
  epoch?: string
}

function createSyntheticClient(
  sessionId: string,
  journal: SyntheticJournal,
  options: {
    legacyHost?: boolean
    failBeforeCount?: number
    failEarlierOperationsCount?: number
    supportsFromSequence?: boolean
  } = {}
) {
  const historyRequests: AgentSessionHistoryRequest[] = []
  const earlierOperationsCalls: EarlierOperationsCall[] = []
  let failBeforeRemaining = options.failBeforeCount ?? 0
  let failEarlierRemaining = options.failEarlierOperationsCount ?? 0
  const supportsFromSequence = options.supportsFromSequence ?? true

  const client: RpcClient = {
    sendRequest: vi.fn(async (method: string, params: unknown): Promise<RpcResponse> => {
      if (method === 'agentSession.hold') {
        return { id: 'hold', ok: true, result: { held: true } }
      }
      if (method === 'agentSession.release') {
        return { id: 'release', ok: true, result: { released: true } }
      }
      if (method === 'agentSession.currentRequests') {
        return { id: 'reqs', ok: true, result: { requests: [] } }
      }
      if (method === 'agentSession.earlierOperations' && isEarlierOperationsCall(params)) {
        const query = params
        earlierOperationsCalls.push(query)
        if (options.legacyHost) {
          return {
            id: 'eo-legacy',
            ok: false,
            error: {
              code: 'method_not_found',
              message: 'Unknown method: agentSession.earlierOperations'
            }
          }
        }
        if (failEarlierRemaining > 0) {
          failEarlierRemaining -= 1
          return {
            id: 'eo-err',
            ok: false,
            error: { code: 'runtime_error', message: 'transient lookup error' }
          }
        }
        let earliest: number | null = null
        for (const opId of query.operationIds) {
          const sub = journal.submissions.find(
            (s) => s.clientMessageId === opId || s.queuedMessageId === opId
          )
          if (!sub || sub.dispatchState !== 'accepted') {
            continue
          }
          const promptKey = agentJournalSubmissionKey(sub.clientMessageId)
          for (const item of journal.items) {
            const matches =
              item.itemId === promptKey ||
              item.itemId === sub.providerItemId ||
              (item.body.kind === 'turn' && item.body.userItemId === promptKey)
            if (
              matches &&
              item.sequence < query.beforeSequence &&
              (earliest === null || item.sequence < earliest)
            ) {
              earliest = item.sequence
            }
          }
        }
        return {
          id: 'eo',
          ok: true,
          result: {
            earliestSequence: earliest,
            ...(supportsFromSequence ? { supportsFromSequence: true } : {})
          }
        }
      }
      if (method === 'agentSession.history' && isHistoryRequest(params)) {
        const req = params
        historyRequests.push(req)
        if (req.direction === 'before') {
          if (failBeforeRemaining > 0) {
            failBeforeRemaining -= 1
            return {
              id: 'hist-err',
              ok: false,
              error: { code: 'runtime_error', message: 'transient read error' }
            }
          }
          const beforeSeq = req.cursor?.sequence ?? 0
          const eligible = journal.items.filter(
            (item) =>
              item.sequence < beforeSeq &&
              (req.fromSequence === undefined || item.sequence >= req.fromSequence)
          )
          const slice = eligible.slice(-(req.limit ?? 200))
          const result: AgentSessionHistoryResult = {
            ok: true,
            page: pageForSlice(
              sessionId,
              journal,
              slice,
              'before',
              slice.length > 0 && slice[0]!.sequence > 1
            )
          }
          return { id: 'hist', ok: true, result }
        }
      }
      return { id: 'ok', ok: true, result: {} }
    }),
    subscribe: (method, _params, onEvent) => {
      if (method === 'agentSession.subscribe') {
        // Initial tail snapshot holds the newest 75 rows (turns 2..4); turn 1 (`queued-op-1`/`send-1`) sits older.
        const tail = journal.items.slice(-75)
        const event: AgentSessionSubscribeEvent = {
          type: 'snapshot',
          sessionId,
          fence: 1,
          page: pageForSlice(sessionId, journal, tail, 'tail', tail[0]!.sequence > 1)
        }
        queueMicrotask(() => onEvent(event))
      }
      return () => {}
    },
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    updateTerminalSubscriptionViewport: () => {},
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }

  return { client, historyRequests, earlierOperationsCalls }
}

type ReaderSnapshot = {
  items: readonly AgentJournalRenderItem[]
  submissions: readonly AgentJournalSubmission[]
  groupTurnItems: ReturnType<ReturnType<typeof createBotGroupJournalIndexer>>
  readCurrent: boolean
}

function Harness({
  client,
  sessionId,
  operationIds,
  queuedIds = NO_QUEUED_IDS,
  visible = true,
  connected = true,
  onSnapshot
}: {
  client: RpcClient
  sessionId: string
  operationIds: readonly string[]
  queuedIds?: readonly string[]
  visible?: boolean
  connected?: boolean
  onSnapshot: (snapshot: ReaderSnapshot) => void
}): null {
  const sessionState = useMobileStructuredAgentState({
    client,
    sessionId,
    sessionKey: `host-1:${sessionId}`,
    enabled: visible,
    connected
  })
  const { state, olderPages, loadEarlier, savedAt } = sessionState
  const journal = useMemo(
    () => ({ items: state.items, submissions: state.submissions }),
    [state.items, state.submissions]
  )
  const turnAnchors = useMemo(
    () => structuredAgentTurnAnchors(journal.items, journal.submissions),
    [journal.items, journal.submissions]
  )
  const indexJournal = useMemo(() => createBotGroupJournalIndexer(), [])
  const groupTurnItems = useMemo(
    () => indexJournal(journal, operationIds, turnAnchors),
    [indexJournal, journal, operationIds, turnAnchors]
  )
  const holdsQueuedMessage = useMemo(() => (id: string) => queuedIds.includes(id), [queuedIds])
  const readCurrent = state.status === 'ready' && savedAt === null
  useMobileBotGroupHistoryPaging({
    client,
    sourceIdentity: 'host-1',
    sessionId,
    operationIds,
    visible,
    connected,
    epoch: state.epoch,
    readCurrent,
    hasMore: state.hasOlder && olderPages !== 'unavailable',
    loadingEarlier: olderPages === 'loading',
    journal: groupTurnItems,
    oldestSequence: state.items[0]?.sequence ?? null,
    holdsQueuedMessage,
    loadEarlier
  })
  onSnapshot({
    items: state.items,
    submissions: state.submissions,
    groupTurnItems,
    readCurrent
  })
  return null
}

const mounted: ReactTestRenderer[] = []
afterEach(() => {
  while (mounted.length > 0) {
    const renderer = mounted.pop()
    act(() => {
      renderer?.unmount()
    })
  }
  vi.useRealTimers()
})

async function flushMicrotasks(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

function mountHarness(props: Parameters<typeof Harness>[0]) {
  let renderer!: ReactTestRenderer
  act(() => {
    renderer = create(createElement(Harness, props))
  })
  mounted.push(renderer)
  return renderer
}

describe('useMobileBotGroupHistoryPaging', () => {
  it('pages back an off-page queued owner message via earlierOperations + fromSequence and resolves its reply rows', async () => {
    const sessionId = 'bot-group-member-mobile-queued'
    const journal = buildQueuedOwnerJournal()
    const server = createSyntheticClient(sessionId, journal)
    let latest!: ReaderSnapshot

    mountHarness({
      client: server.client,
      sessionId,
      operationIds: ['queued-op-1', 'op-2', 'op-3', 'op-4'],
      onSnapshot: (snapshot) => {
        latest = snapshot
      }
    })
    await flushMicrotasks()

    expect(latest.items).toHaveLength(100)
    expect(latest.groupTurnItems('queued-op-1')).toHaveLength(25)
    expect(
      latest
        .groupTurnItems('queued-op-1')
        .some(
          (item) =>
            item.body.kind === 'message' &&
            item.body.blocks.some(
              (block) => block.type === 'text' && block.text === 'Reply for queued-op-1'
            )
        )
    ).toBe(true)
    expect(server.earlierOperationsCalls).toEqual([
      {
        sessionId,
        operationIds: ['queued-op-1'],
        beforeSequence: 26,
        epoch: EPOCH
      }
    ])
    expect(server.historyRequests).toHaveLength(1)
    expect(server.historyRequests[0]).toMatchObject({
      sessionId,
      direction: 'before',
      fromSequence: 1
    })
  })

  it('does not query earlierOperations or loadEarlier for a still-queued card', async () => {
    const sessionId = 'bot-group-member-mobile-still-queued'
    const journal = buildQueuedOwnerJournal()
    const server = createSyntheticClient(sessionId, journal)
    let latest!: ReaderSnapshot

    mountHarness({
      client: server.client,
      sessionId,
      operationIds: ['op-2', 'op-3', 'op-4', 'queued-op-2'],
      queuedIds: ['queued-op-2'],
      onSnapshot: (snapshot) => {
        latest = snapshot
      }
    })
    await flushMicrotasks()

    expect(latest.readCurrent).toBe(true)
    expect(server.earlierOperationsCalls).toEqual([])
    expect(server.historyRequests).toEqual([])
  })

  it('settles cleanly without calling loadEarlier for a brand-new unsubmitted operation', async () => {
    const sessionId = 'bot-group-member-mobile-new-op'
    const journal = buildQueuedOwnerJournal()
    const server = createSyntheticClient(sessionId, journal)
    let latest!: ReaderSnapshot

    mountHarness({
      client: server.client,
      sessionId,
      operationIds: ['op-2', 'op-3', 'op-4', 'op-unsubmitted'],
      onSnapshot: (snapshot) => {
        latest = snapshot
      }
    })
    await flushMicrotasks()

    expect(latest.readCurrent).toBe(true)
    expect(server.earlierOperationsCalls).toHaveLength(1)
    expect(server.earlierOperationsCalls[0]?.operationIds).toEqual(['op-unsubmitted'])
    expect(server.historyRequests).toEqual([])
  })

  it('falls back to plain loadEarlier when a legacy host returns method_not_found for earlierOperations', async () => {
    const sessionId = 'bot-group-member-mobile-legacy'
    const journal = buildQueuedOwnerJournal()
    const server = createSyntheticClient(sessionId, journal, { legacyHost: true })
    let latest!: ReaderSnapshot

    mountHarness({
      client: server.client,
      sessionId,
      operationIds: ['queued-op-1', 'op-2', 'op-3', 'op-4'],
      onSnapshot: (snapshot) => {
        latest = snapshot
      }
    })
    await flushMicrotasks()

    expect(latest.items).toHaveLength(100)
    expect(latest.groupTurnItems('queued-op-1')).toHaveLength(25)
    expect(server.historyRequests).toHaveLength(1)
    expect(server.historyRequests[0]?.fromSequence).toBeUndefined()
  })

  it('chunks more than 128 missing operation IDs across multiple earlierOperations calls without dropping later IDs', async () => {
    const sessionId = 'bot-group-member-mobile-chunk-128'
    const journal = buildQueuedOwnerJournal()
    const server = createSyntheticClient(sessionId, journal)
    let latest!: ReaderSnapshot
    const preClearOps = Array.from({ length: 135 }, (_, index) => `pre-clear-${index + 1}`)

    mountHarness({
      client: server.client,
      sessionId,
      operationIds: [...preClearOps, 'queued-op-1', 'op-2', 'op-3', 'op-4'],
      onSnapshot: (snapshot) => {
        latest = snapshot
      }
    })
    await flushMicrotasks(12)

    expect(latest.items).toHaveLength(100)
    expect(latest.groupTurnItems('queued-op-1')).toHaveLength(25)
    expect(server.earlierOperationsCalls).toHaveLength(2)
    expect(server.earlierOperationsCalls[0]?.operationIds).toHaveLength(128)
    expect(server.earlierOperationsCalls[1]?.operationIds).toContain('queued-op-1')
  })

  it('backs off transient RPC failures and stops after 3 retries', async () => {
    vi.useFakeTimers()
    const sessionId = 'bot-group-member-mobile-retry-cap'
    const journal = buildQueuedOwnerJournal()
    const server = createSyntheticClient(sessionId, journal, { failBeforeCount: 100 })

    mountHarness({
      client: server.client,
      sessionId,
      operationIds: ['queued-op-1', 'op-2', 'op-3', 'op-4'],
      onSnapshot: () => {}
    })

    for (let step = 0; step < 20; step += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000)
      })
    }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })

    // 1 initial attempt + 3 bounded retries = 4 total.
    expect(server.historyRequests.filter((r) => r.direction === 'before')).toHaveLength(4)
  })
})
