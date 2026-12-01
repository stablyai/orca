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

function installSyntheticServer(sessionId: string, journal: SyntheticJournal) {
  let subscriberCallback: ((event: AgentSessionSubscribeEvent) => void) | null = null
  const pageFor = (
    slice: AgentJournalRenderItem[],
    direction: 'tail' | 'before',
    hasOlder: boolean
  ): AgentSessionHistoryPage => {
    const ids = new Set(slice.map((item) => item.itemId))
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
      submissions: journal.submissions.filter(
        (sub) =>
          ids.has(agentJournalSubmissionKey(sub.clientMessageId)) ||
          (typeof sub.providerItemId === 'string' && ids.has(sub.providerItemId))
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
        const limit = params.limit ?? AGENT_SESSION_INITIAL_HISTORY_LIMIT
        if (params.direction === 'tail') {
          const slice = journal.items.slice(-limit)
          const res: AgentSessionHistoryResult = {
            ok: true,
            page: pageFor(slice, 'tail', slice[0]!.sequence > 1)
          }
          return res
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
        const beforeSeq =
          typeof params === 'object' && params !== null && 'beforeSequence' in params
            ? Number(params.beforeSequence)
            : 0
        const first = journal.items.find((item) => item.sequence < beforeSeq)
        return { earliestSequence: first ? first.sequence : null }
      }
      if (method === 'agentSession.options') {
        return { options: {}, capabilities: {} }
      }
      return {}
    }
  )

  return {
    emitEvent: (event: AgentSessionSubscribeEvent) => subscriberCallback?.(event)
  }
}

function NormalChatReader({ sessionId, visible }: { sessionId: string; visible: boolean }): null {
  useStructuredAgentSessionRead({ sessionId, target: TARGET, isVisible: visible })
  return null
}

describe('bot-group missing-operation gating and single-turn lifecycle recovery', () => {
  beforeEach(() => {
    mocks.call.mockReset()
    mocks.subscribe.mockReset()
    resetStructuredAgentSessionReadOwnersForTests()
  })

  afterEach(() => {
    cleanup()
    resetStructuredAgentSessionReadOwnersForTests()
  })

  it('does zero missing-operation classification when hidden or when hasOlder is false', async () => {
    const classifySpy = vi.spyOn(missingOps, 'classifyMissingBotGroupOperations')
    try {
      const hiddenSessionId = 'bot-group-member-hidden-skip'
      const journal100 = buildTurnJournal(4, 25)
      const hiddenServer = installSyntheticServer(hiddenSessionId, journal100)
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

      // Visible reader whose entire history fits in the initial window (hasOlder === false).
      const smallSessionId = 'bot-group-member-complete-skip'
      const journal50 = buildTurnJournal(2, 25)
      installSyntheticServer(smallSessionId, journal50)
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

      // Control: making the 100-row reader visible classifies and recovers turn 1.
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
        expect(hiddenBox.current?.groupTurnItems('op-1').length).toBe(25)
      })
      expect(classifySpy.mock.calls.length).toBeGreaterThan(0)
    } finally {
      classifySpy.mockRestore()
    }
  })

  it('pages back the lifecycle row of a 76-row single turn so it does not stay in Starting state', async () => {
    const sessionId = 'bot-group-member-76-row-single-turn'
    const journal = buildTurnJournal(1, 76)
    installSyntheticServer(sessionId, journal)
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
})
