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
import { createBotGroupJournalIndexer } from '../../../../shared/bots/bot-group'
import { botGroupRoomOrder } from '../../../../shared/bots/bot-group-room-order'
import * as turnMembership from '../../../../shared/native-chat/transcript/turns/native-chat-turn-membership'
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
import * as missingOps from './bot-group-missing-operations'
import { useStructuredAgentSessionRead } from '../native-chat/session/structured/read/use-structured-agent-session-read'
import { resetStructuredAgentSessionReadOwnersForTests } from '../native-chat/session/structured/read/structured-agent-session-read-owner-registry'

const TARGET: RuntimeClientTarget = { kind: 'local' }
const EPOCH = 'epoch-1'

type SyntheticJournal = {
  items: AgentJournalRenderItem[]
  submissions: AgentJournalSubmission[]
  operationIds: string[]
}

function buildTurnJournal(turnCount: number, rowsPerTurn = 25): SyntheticJournal {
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
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: `Turn ${turn}` }] }
    })
    for (let step = 0; step < rowsPerTurn - 2; step += 1) {
      items.push({
        itemId: `reply-${turn}-${step}`,
        revision: 1,
        sequence: sequence++,
        observedAt: startedAt + 2 + step,
        turnScope: { kind: 'turn', turnItemId },
        body: {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: `Step ${turn}-${step}` }]
        }
      })
    }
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

function isHistoryRequest(value: unknown): value is AgentSessionHistoryRequest {
  return typeof value === 'object' && value !== null && 'sessionId' in value && 'direction' in value
}

type SessionServerEntry = {
  journal: SyntheticJournal
  legacyHost: boolean
  failBeforeOnCalls: Set<number>
  beforeCount: number
  historyRequests: AgentSessionHistoryRequest[]
  subscriberCallback: ((event: AgentSessionSubscribeEvent) => void) | null
}

const sessionRegistry = new Map<string, SessionServerEntry>()

function installSessionRouter(): void {
  mocks.subscribe.mockImplementation(
    async (
      _target: RuntimeClientTarget,
      params: unknown,
      onEvent: (event: AgentSessionSubscribeEvent) => void
    ) => {
      const sessionId =
        typeof params === 'object' && params !== null && 'sessionId' in params
          ? String(params.sessionId)
          : ''
      const entry = sessionRegistry.get(sessionId)
      if (entry) {
        entry.subscriberCallback = onEvent
        const head = entry.journal.items.at(-1)!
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
      }
      return { unsubscribe: () => {} }
    }
  )

  mocks.call.mockImplementation(
    async (_target: RuntimeClientTarget, method: string, params: unknown) => {
      const sessionId =
        typeof params === 'object' && params !== null && 'sessionId' in params
          ? String(params.sessionId)
          : ''
      const entry = sessionRegistry.get(sessionId)
      if (!entry) {
        return {}
      }
      const { journal } = entry
      const pageFor = (
        slice: AgentJournalRenderItem[],
        direction: 'tail' | 'before',
        hasOlder: boolean
      ): AgentSessionHistoryPage => {
        const ids = new Set(slice.map((item) => item.itemId))
        const head = journal.items.at(-1)!
        const oldest = slice[0]
        const newest = slice.at(-1)
        const minSeq = oldest?.sequence ?? 0
        const maxSeq = newest?.sequence ?? 0
        return {
          sessionId,
          epoch: EPOCH,
          fence: 1,
          direction,
          items: slice,
          removedItemIds: [],
          submissions: journal.submissions.filter(
            (sub) =>
              ids.has(agentJournalSubmissionKey(sub.clientMessageId)) ||
              (typeof sub.providerItemId === 'string' && ids.has(sub.providerItemId)) ||
              (sub.dispatchState === 'rejected' &&
                sub.submittedSequence !== undefined &&
                sub.submittedSequence >= minSeq &&
                sub.submittedSequence <= maxSeq)
          ),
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

      if (method === 'agentSession.history' && isHistoryRequest(params)) {
        entry.historyRequests.push(params)
        const limit = params.limit ?? AGENT_SESSION_INITIAL_HISTORY_LIMIT
        if (params.direction === 'tail') {
          const slice = journal.items.slice(-limit)
          const res: AgentSessionHistoryResult = {
            ok: true,
            page: pageFor(slice, 'tail', slice[0]!.sequence > 1)
          }
          return res
        }
        entry.beforeCount += 1
        if (entry.failBeforeOnCalls.has(entry.beforeCount)) {
          throw new Error('transient before failure')
        }
        const beforeSeq = params.cursor?.sequence ?? 0
        const slice = journal.items.filter((item) => item.sequence < beforeSeq).slice(-limit)
        const res: AgentSessionHistoryResult = {
          ok: true,
          page: pageFor(slice, 'before', slice.length > 0 && slice[0]!.sequence > 1)
        }
        return res
      }
      if (method === 'agentSession.earlierOperations') {
        if (entry.legacyHost) {
          throw Object.assign(new Error('Unknown method: agentSession.earlierOperations'), {
            code: 'method_not_found'
          })
        }
        const beforeSeq =
          typeof params === 'object' && params !== null && 'beforeSequence' in params
            ? Number(params.beforeSequence)
            : 0
        const opIds =
          typeof params === 'object' &&
          params !== null &&
          'operationIds' in params &&
          Array.isArray(params.operationIds)
            ? params.operationIds.map(String)
            : []
        let earliest: number | null = null
        for (const opId of opIds) {
          const sub = journal.submissions.find(
            (s) => s.clientMessageId === opId || s.queuedMessageId === opId
          )
          if (!sub || (sub.dispatchState !== 'accepted' && sub.dispatchState !== 'rejected')) {
            continue
          }
          if (
            sub.dispatchState === 'rejected' &&
            sub.submittedSequence !== undefined &&
            sub.submittedSequence < beforeSeq
          ) {
            const seq = Math.max(sub.submittedSequence, 1)
            earliest = earliest === null ? seq : Math.min(earliest, seq)
          }
          const promptKey = agentJournalSubmissionKey(sub.clientMessageId)
          for (const item of journal.items) {
            if (
              (item.itemId === promptKey ||
                item.itemId === sub.providerItemId ||
                (item.body.kind === 'turn' && item.body.userItemId === promptKey)) &&
              item.sequence < beforeSeq
            ) {
              earliest = earliest === null ? item.sequence : Math.min(earliest, item.sequence)
            }
          }
        }
        return { earliestSequence: earliest }
      }
      if (method === 'agentSession.options') {
        return { options: {}, capabilities: {} }
      }
      return {}
    }
  )
}

function registerSyntheticSession(
  sessionId: string,
  journal: SyntheticJournal,
  options: { legacyHost?: boolean; failBeforeOnCalls?: number[] } = {}
) {
  const entry: SessionServerEntry = {
    journal,
    legacyHost: options.legacyHost ?? false,
    failBeforeOnCalls: new Set(options.failBeforeOnCalls ?? []),
    beforeCount: 0,
    historyRequests: [],
    subscriberCallback: null
  }
  sessionRegistry.set(sessionId, entry)
  return {
    historyRequests: entry.historyRequests,
    emitEvent: (event: AgentSessionSubscribeEvent) => entry.subscriberCallback?.(event)
  }
}

function NormalChatReader({ sessionId, visible }: { sessionId: string; visible: boolean }): null {
  useStructuredAgentSessionRead({ sessionId, target: TARGET, isVisible: visible })
  return null
}

describe('bot-group missing-operation gating, rejected ops, and room-order legacy fallback', () => {
  beforeEach(() => {
    mocks.call.mockReset()
    mocks.subscribe.mockReset()
    sessionRegistry.clear()
    installSessionRouter()
    resetStructuredAgentSessionReadOwnersForTests()
  })

  afterEach(() => {
    vi.useRealTimers()
    cleanup()
    resetStructuredAgentSessionReadOwnersForTests()
  })

  it('uses the indexed running turn when its lifecycle row is above the loaded page', () => {
    const operationId = 'op-running'
    const turnItemId = 'turn-running'
    const latestTurn = {
      itemId: turnItemId,
      observedAt: 10,
      turn: {
        turnId: 'provider-turn',
        state: 'running' as const,
        userItemId: agentJournalSubmissionKey(operationId),
        startedAt: 5
      }
    }
    const tail: AgentJournalRenderItem = {
      itemId: 'tail',
      revision: 1,
      sequence: 75,
      observedAt: 75,
      turnScope: { kind: 'turn', turnItemId },
      body: {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text: 'Still working' }]
      }
    }
    const journal = createBotGroupJournalIndexer()(
      { items: [tail], submissions: [] },
      [operationId],
      new Map(),
      latestTurn
    )

    expect(journal(operationId)).toEqual([tail])
    expect(journal.offPageRunningTurn(operationId)).toEqual(latestTurn.turn)
    expect(
      missingOps.classifyMissingBotGroupOperations([operationId], journal, () => false, 75)
        .missingKey
    ).toBe(operationId)

    const header: AgentJournalRenderItem = {
      itemId: turnItemId,
      revision: 1,
      sequence: 1,
      observedAt: 5,
      body: {
        kind: 'turn',
        turnId: latestTurn.turn.turnId,
        state: 'running',
        userItemId: latestTurn.turn.userItemId,
        startedAt: latestTurn.turn.startedAt
      }
    }
    const loadedJournal = createBotGroupJournalIndexer()(
      { items: [header, tail], submissions: [] },
      [operationId],
      new Map(),
      latestTurn
    )
    expect(loadedJournal.offPageRunningTurn(operationId)).toBeNull()
  })

  it('does zero classification when hidden or complete, and calls structuredAgentTurnAnchors once per update', async () => {
    const classifySpy = vi.spyOn(missingOps, 'classifyMissingBotGroupOperations')
    const anchorsSpy = vi.spyOn(turnMembership, 'structuredAgentTurnAnchors')
    try {
      const hiddenSessionId = 'bot-group-member-hidden-skip'
      const journal100 = buildTurnJournal(4, 25)
      const hiddenServer = registerSyntheticSession(hiddenSessionId, journal100)
      const hiddenBox: { current: BotGroupSession | null } = { current: null }
      const hiddenTurn = {
        sessionId: hiddenSessionId,
        agent: 'codex' as const,
        operationIds: journal100.operationIds
      }
      const hiddenView = render(
        <>
          <NormalChatReader sessionId={hiddenSessionId} visible />
          <BotGroupSessionReader
            target={TARGET}
            turn={hiddenTurn}
            visible={false}
            report={(_id, session) => {
              hiddenBox.current = session
            }}
          />
        </>
      )
      await waitFor(() => {
        expect(hiddenBox.current?.readCurrent).toBe(true)
      })
      for (let seq = 101; seq <= 103; seq += 1) {
        hiddenServer.emitEvent({
          type: 'batch',
          sessionId: hiddenSessionId,
          batch: {
            cursor: { epoch: EPOCH, sequence: seq },
            items: [
              {
                itemId: `live-${seq}`,
                revision: 1,
                sequence: seq,
                observedAt: 90_000 + seq,
                body: { kind: 'status', text: `tick ${seq}` }
              }
            ],
            removedItemIds: [],
            submissions: []
          },
          fence: 1,
          working: false,
          latestTurn: null
        })
      }
      await waitFor(() => {
        expect(hiddenBox.current?.journalItems.some((item) => item.itemId === 'live-103')).toBe(
          true
        )
      })
      expect(classifySpy).toHaveBeenCalledTimes(0)

      const smallSessionId = 'bot-group-member-complete-skip'
      const journal50 = buildTurnJournal(2, 25)
      registerSyntheticSession(smallSessionId, journal50)
      const smallBox: { current: BotGroupSession | null } = { current: null }
      render(
        <BotGroupSessionReader
          target={TARGET}
          turn={{ sessionId: smallSessionId, agent: 'codex', operationIds: journal50.operationIds }}
          visible
          report={(_id, session) => {
            smallBox.current = session
          }}
        />
      )
      await waitFor(() => {
        expect(smallBox.current?.readCurrent).toBe(true)
        expect(smallBox.current?.hasOlder).toBe(false)
      })
      expect(classifySpy).toHaveBeenCalledTimes(0)

      // Control: making hiddenSessionId visible recovers op-1 from journal100 (routed by sessionId)
      // and never runs a duplicate structuredAgentTurnAnchors call inside classifyMissingBotGroupOperations.
      anchorsSpy.mockClear()
      hiddenView.rerender(
        <>
          <NormalChatReader sessionId={hiddenSessionId} visible />
          <BotGroupSessionReader
            target={TARGET}
            turn={hiddenTurn}
            visible
            report={(_id, session) => {
              hiddenBox.current = session
            }}
          />
        </>
      )
      await waitFor(() => {
        expect(hiddenBox.current?.journalItems.length).toBe(103)
        expect(hiddenBox.current?.groupTurnItems('op-1').length).toBe(25)
      })
      expect(classifySpy.mock.calls.length).toBeGreaterThan(0)
      // Only 1 anchor computation on the older-page update (shared between indexer and classifier).
      expect(anchorsSpy.mock.calls.length).toBeLessThanOrEqual(2)
    } finally {
      classifySpy.mockRestore()
      anchorsSpy.mockRestore()
    }
  })

  it('pages back the lifecycle row of a 76-row single turn so it does not stay in Starting state', async () => {
    const sessionId = 'bot-group-member-76-row-single-turn'
    const journal = buildTurnJournal(1, 76)
    registerSyntheticSession(sessionId, journal)
    const box: { current: BotGroupSession | null } = { current: null }
    render(
      <BotGroupSessionReader
        target={TARGET}
        turn={{ sessionId, agent: 'codex', operationIds: journal.operationIds }}
        visible
        report={(_id, session) => {
          box.current = session
        }}
      />
    )
    await waitFor(() => {
      expect(box.current?.journalItems.length).toBe(76)
      expect(
        box.current
          ?.groupTurnItems('op-1')
          .some((item) => item.body.kind === 'turn' && item.body.state === 'completed')
      ).toBe(true)
    })
  })

  it('recovers a rejected bot-group operation from older history instead of showing Starting', async () => {
    const sessionId = 'bot-group-member-rejected-older-op'
    const journal = buildTurnJournal(4, 25)
    journal.submissions[0] = {
      ...journal.submissions[0]!,
      dispatchState: 'rejected',
      providerItemId: null,
      reason: 'Quota exceeded',
      submittedSequence: 1
    }
    registerSyntheticSession(sessionId, journal)
    const box: { current: BotGroupSession | null } = { current: null }
    render(
      <BotGroupSessionReader
        target={TARGET}
        turn={{ sessionId, agent: 'codex', operationIds: journal.operationIds }}
        visible
        report={(_id, session) => {
          box.current = session
        }}
      />
    )
    await waitFor(() => {
      const rejected = box.current?.submissions.find((sub) => sub.clientMessageId === 'op-1')
      expect(rejected?.dispatchState).toBe('rejected')
      expect(rejected?.reason).toBe('Quota exceeded')
    })
  })

  it('recovers older turns on a legacy host even when room reading order places a newer reply first', async () => {
    const sessionId = 'bot-group-member-legacy-room-order'
    const journal = buildTurnJournal(4, 25)
    registerSyntheticSession(sessionId, journal, { legacyHost: true })
    // Root A -> Root B (older op-1) -> reply to A (newer op-4): botGroupRoomOrder yields [op-4, op-1].
    const ordered = botGroupRoomOrder([
      { id: 'msg-a', sequence: 1, op: null },
      { id: 'msg-b', sequence: 2, op: 'op-1' },
      { id: 'msg-a-reply', sequence: 3, rootRequestId: 'msg-a', rootSequence: 1, op: 'op-4' }
    ])
    const operationIds = ordered.flatMap((line) => (line.op ? [line.op] : []))
    expect(operationIds).toEqual(['op-4', 'op-1'])

    const box: { current: BotGroupSession | null } = { current: null }
    render(
      <BotGroupSessionReader
        target={TARGET}
        turn={{ sessionId, agent: 'codex', operationIds }}
        visible
        report={(_id, session) => {
          box.current = session
        }}
      />
    )
    await waitFor(() => {
      expect(box.current?.journalItems.length).toBe(100)
      expect(box.current?.groupTurnItems('op-1').length).toBe(25)
    })
  })

  it('does not set admittedOnPage for accepted operations before a /clear floor and loads full history on a legacy host', async () => {
    const clearItem: AgentJournalRenderItem = {
      itemId: 'clear-row',
      revision: 1,
      sequence: 50,
      observedAt: 50_000,
      body: {
        kind: 'status',
        text: 'Cleared',
        contextClear: { operationId: 'clear-op', afterFence: 1, clearedAt: 50_000 }
      }
    }
    const preClearSub: AgentJournalSubmission = {
      clientMessageId: 'pre-clear-op',
      fence: 1,
      payloadFingerprint: 'fp-clear',
      dispatchState: 'accepted',
      providerItemId: null,
      reason: null,
      submittedAt: 10_000,
      resolvedAt: 10_001
    }
    const journalIndex = createBotGroupJournalIndexer()(
      { items: [clearItem], submissions: [preClearSub] },
      ['pre-clear-op']
    )
    const classified = missingOps.classifyMissingBotGroupOperations(
      ['pre-clear-op'],
      journalIndex,
      () => false,
      50
    )
    expect(classified.admittedOnPage).toBe(false)

    // 1,100-row journal (6 pages) on a legacy host lacking earlierOperations restores full history as on main.
    const sessionId = 'bot-group-member-legacy-full-history'
    const journal = buildTurnJournal(44, 25)
    registerSyntheticSession(sessionId, journal, { legacyHost: true })
    const box: { current: BotGroupSession | null } = { current: null }
    render(
      <BotGroupSessionReader
        target={TARGET}
        turn={{ sessionId, agent: 'codex', operationIds: journal.operationIds }}
        visible
        report={(_id, session) => {
          box.current = session
        }}
      />
    )
    await waitFor(() => {
      expect(box.current?.journalItems.length).toBe(1100)
      expect(box.current?.groupTurnItems('op-1').length).toBe(25)
    })
  })
})
