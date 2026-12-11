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
import { AGENT_SESSION_INITIAL_HISTORY_LIMIT } from '../../../../shared/agent-session/agent-session-wire'
import { MAX_RETAINED_OWN_ITEMS } from '../../../../shared/agent-session/view/structured-agent-session-item-retention'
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

/** Complete 25-row turns (default 4 turns = 100 rows; newest 75 rows start cleanly at turn 2). */
function build100RowJournal(turnCount = 4): SyntheticJournal {
  const items: AgentJournalRenderItem[] = []
  const submissions: AgentJournalSubmission[] = []
  const operationIds: string[] = []
  let sequence = 1
  for (let turn = 1; turn <= turnCount; turn += 1) {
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
      resolvedAt: startedAt + 1
    })
  }
  return { items, submissions, operationIds }
}

/** One 120-row turn whose prompt and turn row sit at sequences 1-2, outside the newest 75 rows. */
function buildSplit120RowTurn(): SyntheticJournal {
  const operationId = 'op-split'
  const turnItemId = 'turn-split'
  const promptItemId = agentJournalSubmissionKey(operationId)
  const items: AgentJournalRenderItem[] = [
    {
      itemId: promptItemId,
      revision: 1,
      sequence: 1,
      observedAt: 10_000,
      turnScope: { kind: 'turn', turnItemId },
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Long turn' }] }
    },
    {
      itemId: turnItemId,
      revision: 1,
      sequence: 2,
      observedAt: 10_001,
      body: {
        kind: 'turn',
        turnId: turnItemId,
        state: 'completed',
        userItemId: promptItemId,
        startedAt: 10_000,
        outcome: 'success',
        completedAt: 11_000
      }
    }
  ]
  for (let seq = 3; seq <= 120; seq += 1) {
    items.push({
      itemId: `split-row-${seq}`,
      revision: 1,
      sequence: seq,
      observedAt: 10_000 + seq,
      turnScope: { kind: 'turn', turnItemId },
      body: {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text: `Row ${seq}` }]
      }
    })
  }
  return {
    items,
    submissions: [
      {
        clientMessageId: operationId,
        fence: 1,
        payloadFingerprint: 'fp-split',
        dispatchState: 'accepted',
        providerItemId: promptItemId,
        reason: null,
        submittedAt: 10_000,
        resolvedAt: 10_001
      }
    ],
    operationIds: [operationId]
  }
}

function pageForSlice(
  sessionId: string,
  journal: SyntheticJournal,
  slice: AgentJournalRenderItem[],
  direction: 'tail' | 'before',
  hasOlder: boolean
): AgentSessionHistoryPage {
  const itemIds = new Set(slice.map((item) => item.itemId))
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

function isHistoryRequest(value: unknown): value is AgentSessionHistoryRequest {
  return typeof value === 'object' && value !== null && 'sessionId' in value && 'direction' in value
}

type EarlierOperationsQuery = {
  operationIds: string[]
  beforeSequence: number
  epoch?: string
}

function isEarlierOperationsQuery(value: unknown): value is EarlierOperationsQuery {
  return (
    typeof value === 'object' &&
    value !== null &&
    'operationIds' in value &&
    Array.isArray(value.operationIds) &&
    'beforeSequence' in value &&
    typeof value.beforeSequence === 'number'
  )
}

function installSyntheticServer(
  sessionId: string,
  journal: SyntheticJournal,
  options: {
    failBeforeCount?: number
    legacyHost?: boolean
    onBeforeRequest?: (
      req: AgentSessionHistoryRequest,
      resolveDefault: () => AgentSessionHistoryResult
    ) => Promise<AgentSessionHistoryResult> | AgentSessionHistoryResult
    onEarlierOperations?: (
      query: EarlierOperationsQuery,
      resolveDefault: () => { earliestSequence: number | null }
    ) => Promise<{ earliestSequence: number | null }> | { earliestSequence: number | null }
  } = {}
) {
  const historyRequests: AgentSessionHistoryRequest[] = []
  const earlierOperationsCalls: EarlierOperationsQuery[] = []
  let failBeforeRemaining = options.failBeforeCount ?? 0
  let subscriberCallback: ((event: AgentSessionSubscribeEvent) => void) | null = null

  mocks.subscribe.mockImplementation(
    async (
      _target: RuntimeClientTarget,
      _params: unknown,
      onEvent: (event: AgentSessionSubscribeEvent) => void
    ) => {
      subscriberCallback = onEvent
      const head = journal.items.at(-1)!
      queueMicrotask(() => {
        onEvent({
          type: 'batch',
          sessionId,
          batch: {
            cursor: { epoch: EPOCH, sequence: head.sequence },
            items: [],
            removedItemIds: [],
            submissions: []
          },
          fence: 1,
          working: false,
          latestTurn: null
        })
      })
      return { unsubscribe: () => {} }
    }
  )

  mocks.call.mockImplementation(
    async (_target: RuntimeClientTarget, method: string, params: unknown) => {
      if (method === 'agentSession.history' && isHistoryRequest(params)) {
        const req = params
        historyRequests.push(req)
        const resolveDefault = (): AgentSessionHistoryResult => {
          const limit = req.limit ?? AGENT_SESSION_INITIAL_HISTORY_LIMIT
          if (req.direction === 'tail') {
            const slice = journal.items.slice(-limit)
            return {
              ok: true,
              page: pageForSlice(sessionId, journal, slice, 'tail', slice[0]!.sequence > 1)
            }
          }
          if (req.direction === 'before') {
            if (failBeforeRemaining > 0) {
              failBeforeRemaining -= 1
              throw new Error('transient read error')
            }
            const beforeSeq = req.cursor?.sequence ?? 0
            const eligible = journal.items.filter((item) => item.sequence < beforeSeq)
            const slice = eligible.slice(-limit)
            return {
              ok: true,
              page: pageForSlice(
                sessionId,
                journal,
                slice,
                'before',
                slice.length > 0 && slice[0]!.sequence > 1
              )
            }
          }
          throw new Error(`unexpected direction ${req.direction}`)
        }
        if (req.direction === 'before' && options.onBeforeRequest) {
          return options.onBeforeRequest(req, resolveDefault)
        }
        return resolveDefault()
      }
      if (method === 'agentSession.earlierOperations' && isEarlierOperationsQuery(params)) {
        const query = params
        earlierOperationsCalls.push(query)
        if (options.legacyHost) {
          throw Object.assign(new Error('Unknown method: agentSession.earlierOperations'), {
            code: 'method_not_found'
          })
        }
        const resolveDefault = (): { earliestSequence: number | null } => {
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
          return { earliestSequence: earliest }
        }
        if (options.onEarlierOperations) {
          return options.onEarlierOperations(query, resolveDefault)
        }
        return resolveDefault()
      }
      if (method === 'agentSession.options') {
        return { options: {}, capabilities: {} }
      }
      return {}
    }
  )

  return {
    historyRequests,
    earlierOperationsCalls,
    emitEvent: (event: AgentSessionSubscribeEvent) => subscriberCallback?.(event)
  }
}

function NormalChatReader({ sessionId, visible }: { sessionId: string; visible: boolean }): null {
  useStructuredAgentSessionRead({ sessionId, target: TARGET, isVisible: visible })
  return null
}

function mountReader(sessionId: string, operationIds: readonly string[], visible = true) {
  const box: { current: BotGroupSession | null } = { current: null }
  const view = render(
    <BotGroupSessionReader
      target={TARGET}
      turn={{ sessionId, agent: 'codex', operationIds }}
      visible={visible}
      report={(_id, session) => {
        box.current = session
      }}
    />
  )
  return { box, view }
}

describe('BotGroupSessionReader on unified bounded history path', () => {
  beforeEach(() => {
    mocks.call.mockReset()
    mocks.subscribe.mockReset()
    resetStructuredAgentSessionReadOwnersForTests()
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    resetStructuredAgentSessionReadOwnersForTests()
  })

  it('restores all 100 rows and turn 1 on cold reopen without separate hydration logic', async () => {
    const sessionId = 'bot-group-member-cold-100'
    const journal = build100RowJournal()
    const server = installSyntheticServer(sessionId, journal)
    let latest: BotGroupSession | null = null

    render(
      <BotGroupSessionReader
        target={TARGET}
        turn={{ sessionId, agent: 'codex', operationIds: journal.operationIds }}
        visible
        report={(_id, session) => {
          latest = session
        }}
      />
    )

    await waitFor(() => {
      expect(latest?.journalItems.length).toBe(100)
      expect(latest?.groupTurnItems('op-1').length).toBe(25)
      expect(latest?.groupTurnItems('op-4').length).toBe(25)
    })

    // Initial bounded tail (75) + one older page (200) -> zero overfetch, one indexed lookup.
    expect(server.historyRequests.map((r) => [r.direction, r.limit])).toEqual([
      ['tail', AGENT_SESSION_INITIAL_HISTORY_LIMIT],
      ['before', 200]
    ])
    expect(server.earlierOperationsCalls).toHaveLength(1)
    expect(server.earlierOperationsCalls[0]).toMatchObject({
      operationIds: ['op-1'],
      beforeSequence: 26,
      epoch: EPOCH
    })
  })

  it('recovers complete history on shared-owner attachment and resumes after hide/show interruption', async () => {
    const sessionId = 'bot-group-member-shared-100'
    const journal = build100RowJournal()
    let releaseFirstBefore!: () => void
    let interceptedFirstBefore = false
    const server = installSyntheticServer(sessionId, journal, {
      onBeforeRequest: async (_req, resolveDefault) => {
        if (!interceptedFirstBefore) {
          interceptedFirstBefore = true
          await new Promise<void>((resolve) => {
            releaseFirstBefore = resolve
          })
        }
        return resolveDefault()
      }
    })
    let latest: BotGroupSession | null = null

    const view = render(<NormalChatReader sessionId={sessionId} visible />)
    await waitFor(() => {
      expect(server.historyRequests).toHaveLength(1)
    })

    // Attach bot-group reader to the already-hydrated 75-row owner.
    view.rerender(
      <>
        <NormalChatReader sessionId={sessionId} visible />
        <BotGroupSessionReader
          target={TARGET}
          turn={{ sessionId, agent: 'codex', operationIds: journal.operationIds }}
          visible
          report={(_id, session) => {
            latest = session
          }}
        />
      </>
    )

    await waitFor(() => {
      expect(interceptedFirstBefore).toBe(true)
    })

    // Hide both readers while the older-page read is in flight, then settle it as superseded.
    view.rerender(
      <>
        <NormalChatReader sessionId={sessionId} visible={false} />
        <BotGroupSessionReader
          target={TARGET}
          turn={{ sessionId, agent: 'codex', operationIds: journal.operationIds }}
          visible={false}
          report={(_id, session) => {
            latest = session
          }}
        />
      </>
    )
    releaseFirstBefore()

    // Show both readers again: paging must resume and load turn 1 cleanly.
    view.rerender(
      <>
        <NormalChatReader sessionId={sessionId} visible />
        <BotGroupSessionReader
          target={TARGET}
          turn={{ sessionId, agent: 'codex', operationIds: journal.operationIds }}
          visible
          report={(_id, session) => {
            latest = session
          }}
        />
      </>
    )

    await waitFor(() => {
      expect(latest?.journalItems.length).toBe(100)
      expect(latest?.groupTurnItems('op-1').length).toBe(25)
    })
  })

  it('recovers older turns after a reconnect 1 MiB snapshot truncates loaded history', async () => {
    const sessionId = 'bot-group-member-snapshot-100'
    const journal = build100RowJournal()
    const server = installSyntheticServer(sessionId, journal)
    let latest: BotGroupSession | null = null

    render(
      <BotGroupSessionReader
        target={TARGET}
        turn={{ sessionId, agent: 'codex', operationIds: journal.operationIds }}
        visible
        report={(_id, session) => {
          latest = session
        }}
      />
    )

    await waitFor(() => {
      expect(latest?.journalItems.length).toBe(100)
      expect(latest?.groupTurnItems('op-1').length).toBe(25)
    })

    // Simulate a reconnect snapshot truncated by the 1 MiB budget to the newest 60 rows (seq 41..100).
    server.emitEvent({
      type: 'snapshot',
      sessionId,
      fence: 2,
      page: pageForSlice(sessionId, journal, journal.items.slice(40), 'tail', true)
    })

    await waitFor(() => {
      expect(latest?.journalItems.length).toBe(100)
      expect(latest?.groupTurnItems('op-1').length).toBe(25)
      expect(latest?.groupTurnItems('op-2').length).toBe(25)
    })
  })

  it('recovers a split 120-row turn whose prompt and turn row sit outside the initial 75-row window', async () => {
    const sessionId = 'bot-group-member-split-120'
    const journal = buildSplit120RowTurn()
    installSyntheticServer(sessionId, journal)
    const { box } = mountReader(sessionId, journal.operationIds)
    await waitFor(() => {
      expect(box.current?.journalItems.length).toBe(120)
      expect(box.current?.groupTurnItems('op-split').length).toBe(120)
    })
  })

  it('does not page older history for brand-new unsubmitted operations', async () => {
    const sessionId = 'bot-group-member-new-op'
    const journal = build100RowJournal()
    const server = installSyntheticServer(sessionId, journal)
    // Room only shows turns 2..4 (already in initial 75 rows) plus a brand-new op-5 not yet admitted.
    const { box } = mountReader(sessionId, ['op-2', 'op-3', 'op-4', 'op-5'])

    await waitFor(() => {
      expect(box.current?.readCurrent).toBe(true)
      expect(server.earlierOperationsCalls).toHaveLength(1)
    })
    // Only initial tail; zero `before` calls because op-5 is not in older history.
    expect(server.historyRequests.map((r) => r.direction)).toEqual(['tail'])
  })

  it('caps transient older-page failure retries with backoff instead of looping tightly', async () => {
    vi.useFakeTimers()
    const sessionId = 'bot-group-member-retry-cap'
    const journal = build100RowJournal()
    const server = installSyntheticServer(sessionId, journal, { failBeforeCount: 100 })
    mountReader(sessionId, journal.operationIds)

    // Advance through initial hydration, lookup, and all 3 exponential backoff windows (500 + 1000 + 2000 ms) plus 60 s idle.
    for (let step = 0; step < 20; step += 1) {
      await vi.advanceTimersByTimeAsync(1_000)
    }
    await vi.advanceTimersByTimeAsync(60_000)
    // 1 initial attempt + 3 bounded retries = 4 total, never an uncapped tight retry loop.
    expect(server.historyRequests.filter((r) => r.direction === 'before')).toHaveLength(4)
  })

  it('falls back cleanly on older remote hosts returning method_not_found for earlierOperations', async () => {
    const sessionId = 'bot-group-member-legacy-host'
    const journal = build100RowJournal()
    installSyntheticServer(sessionId, journal, { legacyHost: true })
    const { box } = mountReader(sessionId, journal.operationIds)

    await waitFor(() => {
      expect(box.current?.journalItems.length).toBe(100)
      expect(box.current?.groupTurnItems('op-1').length).toBe(25)
    })
  })

  it('chunks earlierOperations queries past 128 missing operations instead of settling early', async () => {
    const sessionId = 'bot-group-member-over-128-missing'
    const journal = build100RowJournal()
    const server = installSyntheticServer(sessionId, journal)
    const preClearOps = Array.from({ length: 135 }, (_, index) => `pre-clear-op-${index + 1}`)
    const { box } = mountReader(sessionId, [...preClearOps, ...journal.operationIds])

    await waitFor(() => {
      expect(box.current?.journalItems.length).toBe(100)
      expect(box.current?.groupTurnItems('op-1').length).toBe(25)
    })

    expect(server.earlierOperationsCalls).toHaveLength(2)
    expect(server.earlierOperationsCalls[0]?.operationIds).toHaveLength(128)
    expect(server.earlierOperationsCalls[1]?.operationIds).toContain('op-1')
  })

  it('trims expanded history when hidden, preserves a surviving visible reader, and recovers on reopen', async () => {
    const sessionId = 'bot-group-member-trim-on-hide'
    // 48 turns * 25 rows = 1,200 rows (> MAX_RETAINED_OWN_ITEMS = 1,024) so trim visibly contracts the window.
    const journal = build100RowJournal(48)
    installSyntheticServer(sessionId, journal)
    const boxA: { current: BotGroupSession | null } = { current: null }
    const boxB: { current: BotGroupSession | null } = { current: null }
    const turn = { sessionId, agent: 'codex' as const, operationIds: journal.operationIds }
    const pair = (visA: boolean, visB: boolean) => (
      <>
        <BotGroupSessionReader
          target={TARGET}
          turn={turn}
          visible={visA}
          report={(_id, session) => {
            boxA.current = session
          }}
        />
        <BotGroupSessionReader
          target={TARGET}
          turn={turn}
          visible={visB}
          report={(_id, session) => {
            boxB.current = session
          }}
        />
      </>
    )

    const view = render(pair(true, true))
    await waitFor(() => {
      expect(boxA.current?.journalItems.length).toBe(1200)
      expect(boxB.current?.journalItems.length).toBe(1200)
    })

    // Hide Reader A while Reader B stays visible: surviving reader keeps the expanded window.
    view.rerender(pair(false, true))
    expect(boxB.current?.journalItems.length).toBe(1200)

    // Hide Reader B as well: no reader retains history, so the owner trims back to MAX_RETAINED_OWN_ITEMS.
    view.rerender(pair(false, false))
    await waitFor(() => {
      expect(boxA.current?.journalItems.length).toBeLessThanOrEqual(MAX_RETAINED_OWN_ITEMS)
    })

    // Reopen Reader A: pages back all 1,200 rows cleanly.
    view.rerender(pair(true, false))
    await waitFor(() => {
      expect(boxA.current?.journalItems.length).toBe(1200)
      expect(boxA.current?.groupTurnItems('op-1').length).toBe(25)
    })
  })

  it('recovers an older turn behind 400 status rows on an older host returning method_not_found', async () => {
    const sessionId = 'bot-group-member-legacy-status-tail'
    const base = build100RowJournal()
    const turn1 = base.items.slice(0, 3)
    const turn1Sub = base.submissions[0]!
    const statusItems: AgentJournalRenderItem[] = Array.from({ length: 400 }, (_, index) => ({
      itemId: `status-${index + 1}`,
      revision: 1,
      sequence: 4 + index,
      observedAt: 20_000 + index,
      body: { kind: 'status', text: `progress ${index + 1}` }
    }))
    const journal: SyntheticJournal = {
      items: [...turn1, ...statusItems],
      submissions: [turn1Sub],
      operationIds: ['op-1']
    }
    installSyntheticServer(sessionId, journal, { legacyHost: true })
    let latest: BotGroupSession | null = null

    render(
      <BotGroupSessionReader
        target={TARGET}
        turn={{ sessionId, agent: 'codex', operationIds: ['op-1'] }}
        visible
        report={(_id, session) => {
          latest = session
        }}
      />
    )

    await waitFor(() => {
      expect(latest?.groupTurnItems('op-1').length).toBe(3)
    })
  })

  it('re-queries newly revealed operationIds added while an earlierOperations lookup is in flight', async () => {
    const sessionId = 'bot-group-member-in-flight-op-change'
    const journal = build100RowJournal()
    const gate: { release: (() => void) | null } = { release: null }
    let firstLookupStarted = false
    const server = installSyntheticServer(sessionId, journal, {
      onEarlierOperations: (query, resolveDefault) => {
        if (!firstLookupStarted && query.operationIds.includes('brand-new-op')) {
          firstLookupStarted = true
          return new Promise((resolve) => {
            gate.release = () => resolve(resolveDefault())
          })
        }
        return resolveDefault()
      }
    })
    let latest: BotGroupSession | null = null

    const view = render(
      <BotGroupSessionReader
        target={TARGET}
        turn={{ sessionId, agent: 'codex', operationIds: ['op-2', 'op-3', 'op-4', 'brand-new-op'] }}
        visible
        report={(_id, session) => {
          latest = session
        }}
      />
    )

    await waitFor(() => {
      expect(gate.release).not.toBeNull()
    })

    // While the first lookup is still pending, reveal an older operation (e.g. Load earlier messages).
    view.rerender(
      <BotGroupSessionReader
        target={TARGET}
        turn={{
          sessionId,
          agent: 'codex',
          operationIds: ['op-1', 'op-2', 'op-3', 'op-4', 'brand-new-op']
        }}
        visible
        report={(_id, session) => {
          latest = session
        }}
      />
    )

    gate.release?.()

    await waitFor(() => {
      expect(latest?.journalItems.length).toBe(100)
      expect(latest?.groupTurnItems('op-1').length).toBe(25)
    })
    expect(server.earlierOperationsCalls.length).toBeGreaterThanOrEqual(2)
  })

  it('recovers a queued owner message whose dequeued opener fell off the initial tail page', async () => {
    const sessionId = 'bot-group-member-queued-owner-100'
    const base = build100RowJournal()
    const queuedOpId = 'queued-op-1'
    const dequeuedClientId = 'send-1'
    const oldPromptKey = agentJournalSubmissionKey('op-1')
    const newPromptKey = agentJournalSubmissionKey(dequeuedClientId)
    const journal: SyntheticJournal = {
      items: base.items.map((item) => {
        if (item.itemId === oldPromptKey) {
          return { ...item, itemId: newPromptKey }
        }
        if (item.body.kind === 'turn' && item.body.userItemId === oldPromptKey) {
          return { ...item, body: { ...item.body, userItemId: newPromptKey } }
        }
        return item
      }),
      submissions: base.submissions.map((sub) =>
        sub.clientMessageId === 'op-1'
          ? {
              ...sub,
              clientMessageId: dequeuedClientId,
              queuedMessageId: queuedOpId,
              providerItemId: newPromptKey
            }
          : sub
      ),
      operationIds: [queuedOpId, 'op-2', 'op-3', 'op-4']
    }
    const server = installSyntheticServer(sessionId, journal, {
      onEarlierOperations: (_query, resolveDefault) => ({
        ...resolveDefault(),
        supportsFromSequence: true
      })
    })
    const { box } = mountReader(sessionId, journal.operationIds)

    await waitFor(() => {
      expect(box.current?.journalItems.length).toBe(100)
      expect(box.current?.groupTurnItems(queuedOpId).length).toBe(25)
    })

    expect(server.earlierOperationsCalls).toEqual([
      {
        sessionId,
        operationIds: [queuedOpId],
        beforeSequence: 26,
        epoch: EPOCH
      }
    ])
    const beforeReq = server.historyRequests.find((req) => req.direction === 'before')
    expect(beforeReq).toMatchObject({ direction: 'before', fromSequence: 1 })
  })
})
