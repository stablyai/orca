// @vitest-environment happy-dom
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentSessionHistoryPage,
  AgentSessionHistoryRequest,
  AgentSessionHistoryResult,
  AgentSessionSubscribeEvent
} from '../../../../shared/agent-session/agent-session-wire'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'

const mocks = vi.hoisted(() => ({
  call: vi.fn(),
  subscribe: vi.fn()
}))

vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: mocks.call
}))

vi.mock('@/runtime/native-chat/requests/structured-agent-session-subscriptions', () => ({
  subscribeStructuredAgentSession: mocks.subscribe,
  subscribeStructuredAgentSessionStatus: vi.fn(async () => ({ unsubscribe: () => {} })),
  subscribeStructuredAgentSessionTurnCompletions: vi.fn(async () => ({ unsubscribe: () => {} }))
}))

vi.mock('@/attention/agent-subject-read-actions', () => ({
  notifyStructuredAttentionView: vi.fn(),
  sameStructuredReadTarget: () => false
}))

import { BotGroupSessionReader, type BotGroupSession } from './BotGroupSessionReader'
import { useStructuredAgentSessionRead } from '../native-chat/session/structured/read/use-structured-agent-session-read'
import { resetStructuredAgentSessionReadOwnersForTests } from '../native-chat/session/structured/read/structured-agent-session-read-owner-registry'

const TARGET: RuntimeClientTarget = { kind: 'local' }
const EPOCH = 'epoch-1'

type SyntheticJournal = {
  items: AgentJournalRenderItem[]
  submissions: AgentJournalSubmission[]
  operationIds: string[]
}

/** 100 rows across four complete 25-row turns; the newest 75 rows start cleanly at turn 2. */
function build100RowJournal(): SyntheticJournal {
  const items: AgentJournalRenderItem[] = []
  const submissions: AgentJournalSubmission[] = []
  const operationIds: string[] = []
  let sequence = 1
  for (let turn = 1; turn <= 4; turn += 1) {
    const operationId = `op-${turn}`
    const turnItemId = `turn-${turn}`
    const promptItemId = agentJournalSubmissionKey(operationId)
    operationIds.push(operationId)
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
        blocks: [{ type: 'text', text: `Reply for ${operationId}` }]
      }
    })
    submissions.push({
      clientMessageId: operationId,
      fence: 1,
      payloadFingerprint: `fp-${operationId}`,
      dispatchState: 'accepted',
      providerItemId: promptItemId,
      reason: null,
      submittedAt: startedAt,
      resolvedAt: startedAt + 1,
      submittedSequence: (turn - 1) * 25 + 2,
      answeredInTurn: { turnItemId, via: 'start' }
    })
  }
  return { items, submissions, operationIds }
}

function makeHistoryPage(
  sessionId: string,
  journal: SyntheticJournal,
  request: AgentSessionHistoryRequest
): AgentSessionHistoryPage {
  const limit = request.limit ?? 200
  let endExclusive = journal.items.length
  if (request.direction === 'before' && request.cursor) {
    endExclusive = journal.items.findIndex((item) => item.sequence >= request.cursor!.sequence)
    if (endExclusive < 0) {
      endExclusive = journal.items.length
    }
  }
  const start = Math.max(0, endExclusive - limit)
  const slice = journal.items.slice(start, endExclusive)
  const itemIds = new Set(slice.map((item) => item.itemId))
  const submissions = journal.submissions.filter(
    (sub) =>
      itemIds.has(agentJournalSubmissionKey(sub.clientMessageId)) ||
      (sub.providerItemId !== null && itemIds.has(sub.providerItemId))
  )
  const oldest = slice[0] ? { epoch: EPOCH, sequence: slice[0].sequence } : null
  const newestItem = slice.at(-1)
  const newest = newestItem ? { epoch: EPOCH, sequence: newestItem.sequence } : null
  const headSequence = journal.items.at(-1)!.sequence
  const liveCursor = { epoch: EPOCH, sequence: headSequence }
  return {
    sessionId,
    epoch: EPOCH,
    fence: 1,
    direction: request.direction,
    items: slice,
    removedItemIds: [],
    submissions,
    window: {
      oldest,
      newest,
      nextCursor: oldest ?? liveCursor
    },
    liveCursor,
    hasOlder: start > 0,
    hasNewer: endExclusive < journal.items.length,
    latestTurn: {
      itemId: 'turn-4',
      observedAt: 14_000,
      turn: {
        turnId: 'turn-4',
        state: 'completed',
        userItemId: agentJournalSubmissionKey('op-4'),
        startedAt: 14_000,
        outcome: 'success',
        completedAt: 14_500
      }
    },
    working: false
  }
}

function readHistoryRequest(params: Record<string, unknown>): AgentSessionHistoryRequest {
  const direction =
    params.direction === 'before' || params.direction === 'after' ? params.direction : 'tail'
  const cursorObj =
    typeof params.cursor === 'object' && params.cursor !== null ? params.cursor : null
  const cursor =
    cursorObj &&
    'epoch' in cursorObj &&
    'sequence' in cursorObj &&
    typeof cursorObj.epoch === 'string' &&
    typeof cursorObj.sequence === 'number'
      ? { epoch: cursorObj.epoch, sequence: cursorObj.sequence }
      : undefined
  return {
    sessionId: typeof params.sessionId === 'string' ? params.sessionId : '',
    direction,
    ...(cursor ? { cursor } : {}),
    ...(typeof params.limit === 'number' ? { limit: params.limit } : {})
  }
}

function installJournalHost(journal: SyntheticJournal): {
  historyRequests: AgentSessionHistoryRequest[]
} {
  const historyRequests: AgentSessionHistoryRequest[] = []
  mocks.call.mockImplementation(
    async (_target: RuntimeClientTarget, method: string, params: Record<string, unknown>) => {
      if (method === 'agentSession.history') {
        const request = readHistoryRequest(params)
        historyRequests.push(request)
        const result: AgentSessionHistoryResult = {
          ok: true,
          page: makeHistoryPage(request.sessionId, journal, request)
        }
        return result
      }
      return { ok: true }
    }
  )
  mocks.subscribe.mockImplementation(
    async (
      _target: RuntimeClientTarget,
      params: { sessionId: string; cursor?: { epoch: string; sequence: number } },
      onEvent: (event: AgentSessionSubscribeEvent) => void
    ) => {
      const cursor = params.cursor ?? {
        epoch: EPOCH,
        sequence: journal.items.at(-1)!.sequence
      }
      queueMicrotask(() => {
        onEvent({
          type: 'batch',
          sessionId: params.sessionId,
          fence: 1,
          batch: {
            cursor,
            items: [],
            removedItemIds: [],
            submissions: []
          }
        })
      })
      return { unsubscribe: () => {} }
    }
  )
  return { historyRequests }
}

function BoundedPeerReader({
  sessionId,
  onCount
}: {
  sessionId: string
  onCount: (count: number) => void
}): null {
  const read = useStructuredAgentSessionRead({
    sessionId,
    target: TARGET,
    isVisible: true,
    isViewed: false
  })
  onCount(read.state.items.length)
  return null
}

describe('BotGroupSessionReader history paging', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetStructuredAgentSessionReadOwnersForTests()
  })

  afterEach(() => {
    cleanup()
    resetStructuredAgentSessionReadOwnersForTests()
  })

  it('shows all 100 rows after reopen when newest 75 start at a complete turn', async () => {
    const journal = build100RowJournal()
    expect(journal.items).toHaveLength(100)
    installJournalHost(journal)

    let reported: BotGroupSession | null = null
    const report = (_sessionId: string, session: BotGroupSession | null): void => {
      reported = session
    }
    const turn = {
      sessionId: 'bot-group-member-reopen',
      agent: 'claude' as const,
      operationIds: journal.operationIds
    }

    const firstMount = render(
      <BotGroupSessionReader target={TARGET} turn={turn} visible report={report} />
    )
    await waitFor(() => {
      expect(reported?.readCurrent).toBe(true)
      expect(reported?.loadingOlder).toBe(false)
    })
    expect(reported!.journalItems).toHaveLength(100)
    expect(reported!.hasOlder).toBe(false)
    expect(reported!.groupTurnItems('op-1')).toHaveLength(25)

    // Reopen with a fresh read owner as on restart or tab close/reopen.
    firstMount.unmount()
    reported = null
    resetStructuredAgentSessionReadOwnersForTests()

    render(<BotGroupSessionReader target={TARGET} turn={turn} visible report={report} />)
    await waitFor(() => {
      expect(reported?.readCurrent).toBe(true)
      expect(reported?.loadingOlder).toBe(false)
    })
    expect(reported!.journalItems).toHaveLength(100)
    expect(reported!.hasOlder).toBe(false)
    expect(reported!.groupTurnItems('op-1')).toHaveLength(25)
  })

  it('expands a shared read owner already hydrated with the 75-row tail', async () => {
    const journal = build100RowJournal()
    const { historyRequests } = installJournalHost(journal)

    let peerCount = 0
    const view = render(
      <BoundedPeerReader
        sessionId="bot-group-member-shared"
        onCount={(count) => {
          peerCount = count
        }}
      />
    )
    await waitFor(() => {
      expect(peerCount).toBe(75)
    })
    expect(historyRequests[0]).toMatchObject({ direction: 'tail', limit: 75 })

    let reported: BotGroupSession | null = null
    view.rerender(
      <>
        <BoundedPeerReader
          sessionId="bot-group-member-shared"
          onCount={(count) => {
            peerCount = count
          }}
        />
        <BotGroupSessionReader
          target={TARGET}
          turn={{
            sessionId: 'bot-group-member-shared',
            agent: 'claude',
            operationIds: journal.operationIds
          }}
          visible
          report={(_id, session) => {
            reported = session
          }}
        />
      </>
    )

    await waitFor(() => {
      expect(reported?.readCurrent).toBe(true)
      expect(reported?.journalItems).toHaveLength(100)
    })
    expect(reported!.hasOlder).toBe(false)
    expect(reported!.groupTurnItems('op-1')).toHaveLength(25)
  })
})
