import { describe, expect, it } from 'vitest'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalCardSubmission } from '../../../../../shared/agent-session/requests/agent-session-queued-submission'
import {
  latestNativeChatUsageLimitCut,
  latestUnresolvedNativeChatUsageLimitCut,
  type NativeChatUsageLimitCut
} from '../../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import {
  usageLimitContinueAtForCut,
  usageLimitContinueResetForCut,
  usageLimitContinueStateForCut,
  usageLimitLimitedAccountForCut
} from '../../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-auto-continue'
import { drawsNonSuppressedUsageLimitRow } from '../conversation/slots/native-chat-usage-limit-notice-row'
import {
  initialUsageLimitDockState,
  nextUsageLimitDockState,
  resolveActiveUsageLimitStop,
  type UsageLimitDockStop
} from './native-chat-usage-limit-dock-state'

function stopFor(turnItemId: string, resetsAt = 1_800_000_000_000): UsageLimitDockStop {
  const cut: NativeChatUsageLimitCut = { turnItemId, resetsAt }
  const resolved = resolveActiveUsageLimitStop([], cut, 'Codex')
  if (!resolved) {
    throw new Error('Expected synthetic usage-limit stop')
  }
  return resolved
}

function usageLimitJournalItems(
  turnItemId: string,
  extra: readonly AgentJournalRenderItem[] = []
): AgentJournalRenderItem[] {
  const failure = {
    kind: 'usageLimitReached' as const,
    usageLimit: { window: 'session' as const, resetsAt: 1_800_000_000_000 }
  }
  return [
    {
      itemId: turnItemId,
      revision: 1,
      sequence: 1,
      observedAt: 1000,
      body: {
        kind: 'turn',
        turnId: turnItemId,
        state: 'completed',
        outcome: 'failure',
        completedAt: 1500
      }
    },
    {
      itemId: `${turnItemId}-status`,
      revision: 1,
      sequence: 2,
      observedAt: 1500,
      turnScope: { kind: 'turn', turnItemId },
      body: {
        kind: 'status',
        tone: 'warning',
        ...agentSessionFailureWords(failure, { surface: 'row', agentName: 'Codex' })
      }
    },
    ...extra
  ]
}

describe('usage-limit dock state machine', () => {
  it('retains the unresolved cut across pending/held submissions and clears it only on accepted send or newer turn', () => {
    const pendingRow: AgentJournalRenderItem = {
      itemId: agentJournalSubmissionKey('sub-1'),
      revision: 1,
      sequence: 3,
      observedAt: 2000,
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'Continue where you left off.' }]
      }
    }
    const itemsWithPending = usageLimitJournalItems('turn-1', [pendingRow])
    const pendingSub: AgentJournalCardSubmission[] = [
      { clientMessageId: 'sub-1', dispatchState: 'pending' }
    ]

    // Actionable cut pauses while a submission is pending, but the unresolved stop remains active.
    expect(latestNativeChatUsageLimitCut(itemsWithPending, pendingSub)).toBeNull()
    expect(latestUnresolvedNativeChatUsageLimitCut(itemsWithPending, pendingSub)).toEqual({
      turnItemId: 'turn-1',
      resetsAt: 1_800_000_000_000,
      turnEndedAt: 1500
    })

    // Unknown (unconfirmed) dispatch also keeps the unresolved stop visible.
    const unknownSub: AgentJournalCardSubmission[] = [
      { clientMessageId: 'sub-1', dispatchState: 'unknown' }
    ]
    expect(latestUnresolvedNativeChatUsageLimitCut(itemsWithPending, unknownSub)).toEqual({
      turnItemId: 'turn-1',
      resetsAt: 1_800_000_000_000,
      turnEndedAt: 1500
    })

    // Accepted dispatch proves continuation reached the agent and clears the unresolved cut.
    const acceptedSub: AgentJournalCardSubmission[] = [
      { clientMessageId: 'sub-1', dispatchState: 'accepted' }
    ]
    expect(latestUnresolvedNativeChatUsageLimitCut(itemsWithPending, acceptedSub)).toBeNull()

    // A newer turn supersedes the stop regardless of submissions.
    const itemsWithNewTurn = usageLimitJournalItems('turn-1', [
      {
        itemId: 'turn-2',
        revision: 1,
        sequence: 4,
        observedAt: 2500,
        body: { kind: 'turn', turnId: 'turn-2', state: 'running' }
      }
    ])
    expect(latestUnresolvedNativeChatUsageLimitCut(itemsWithNewTurn, [])).toBeNull()
  })

  it('preserves scheduled state, moved-account continueAt, and limitedAccount via the unresolved cut across pending/unknown sends and clears on accepted', () => {
    const pendingRow: AgentJournalRenderItem = {
      itemId: agentJournalSubmissionKey('sub-1'),
      revision: 1,
      sequence: 3,
      observedAt: 2000,
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'Continue where you left off.' }]
      }
    }
    const itemsWithPending = usageLimitJournalItems('turn-1', [pendingRow])
    const published = {
      turnItemId: 'turn-1',
      resetsAt: 1_800_000_000_000,
      continueAt: 1_800_007_200_000,
      limitedAccount: 'personal@example.com',
      state: 'scheduled' as const
    }

    for (const dispatchState of ['pending', 'unknown'] as const) {
      const subs: AgentJournalCardSubmission[] = [{ clientMessageId: 'sub-1', dispatchState }]
      // Actionable cut is null (prevents duplicate sends), while unresolved cut keeps metadata intact.
      expect(latestNativeChatUsageLimitCut(itemsWithPending, subs)).toBeNull()
      const unresolved = latestUnresolvedNativeChatUsageLimitCut(itemsWithPending, subs)
      expect(unresolved?.turnItemId).toBe('turn-1')
      const resetsAt = usageLimitContinueResetForCut(published, unresolved)
      const cutForFeed = { turnItemId: unresolved!.turnItemId, resetsAt }
      expect(usageLimitContinueStateForCut(published, cutForFeed)).toBe('scheduled')
      expect(usageLimitContinueAtForCut(published, cutForFeed)).toBe(1_800_007_200_000)
      expect(usageLimitLimitedAccountForCut(published, cutForFeed)).toBe('personal@example.com')
    }

    const acceptedCut = latestUnresolvedNativeChatUsageLimitCut(itemsWithPending, [
      { clientMessageId: 'sub-1', dispatchState: 'accepted' }
    ])
    expect(acceptedCut).toBeNull()
    expect(usageLimitContinueResetForCut(published, acceptedCut)).toBeUndefined()
  })

  it('suppresses only pure single-block usage-limit rows when the slot callback opts out, preserving them when allowed', () => {
    const pureUsageLimitRow = {
      id: 'row-1',
      role: 'system' as const,
      blocks: [
        {
          type: 'text' as const,
          tone: 'warning' as const,
          text: 'Codex hit its session limit.',
          failure: {
            kind: 'usageLimitReached' as const,
            usageLimit: { window: 'session' as const, resetsAt: 1_800_000_000_000 }
          }
        }
      ],
      timestamp: 1500,
      source: 'transcript' as const
    }
    expect(drawsNonSuppressedUsageLimitRow(pureUsageLimitRow, () => false)).toBe(false)
    expect(drawsNonSuppressedUsageLimitRow(pureUsageLimitRow, () => true)).toBe(true)
  })

  it('keeps an unresolved stop active when non-actionable and clears immediately on scope change', () => {
    const first = stopFor('turn-1')
    const active = initialUsageLimitDockState('host-a:sess-1:epoch-1', first, true)
    const sending = nextUsageLimitDockState(active, {
      scopeKey: 'host-a:sess-1:epoch-1',
      current: first,
      actionable: false,
      reducedMotion: false
    })
    expect(sending).toEqual({
      scopeKey: 'host-a:sess-1:epoch-1',
      phase: 'active',
      stop: first,
      actionable: false
    })

    const restored = nextUsageLimitDockState(sending, {
      scopeKey: 'host-a:sess-1:epoch-1',
      current: first,
      actionable: true,
      reducedMotion: false
    })
    expect(restored.phase).toBe('active')
    expect(restored.actionable).toBe(true)

    // Scope change (host/session/epoch switch) never carries a previous chat's card across chats.
    const switched = nextUsageLimitDockState(active, {
      scopeKey: 'host-a:sess-2:epoch-1',
      current: null,
      actionable: false,
      reducedMotion: false
    })
    expect(switched).toEqual({
      scopeKey: 'host-a:sess-2:epoch-1',
      phase: 'idle',
      stop: null,
      actionable: false
    })
  })

  it('synthesizes a fallback stop from the journal cut when projected messages omit the notice block', () => {
    const cut: NativeChatUsageLimitCut = { turnItemId: 'turn-missing', resetsAt: 1_800_000_000_000 }
    const fallback = resolveActiveUsageLimitStop([], cut, 'Codex')
    expect(fallback?.turnItemId).toBe('turn-missing')
    expect(fallback?.failure).toEqual({
      kind: 'usageLimitReached',
      usageLimit: { resetsAt: 1_800_000_000_000 }
    })
    expect(fallback?.block.usageLimitTurnItemId).toBe('turn-missing')
  })
})
