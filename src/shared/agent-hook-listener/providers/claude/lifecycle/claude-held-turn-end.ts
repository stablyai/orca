import {
  heldTurnCountsAsFinished,
  isAgentStatusHeldOpenByChildWork
} from '../../../../agent-status/lifecycle/agent-lead-status-fold'
import type { HookListenerState } from '../../../listener-state'
import type { ClaudeLeadTurnState } from '../../../main-agent-turn-state'
import { CLAUDE_OWED_TASK_NOTIFICATION_LEASE_MS } from '../background-tasks/claude-owed-task-notifications'
import {
  claudePaneHasRunningChildWork,
  type ClaudePaneStatusResolution
} from './claude-pane-hold-evidence'
import { isClaudeTurnStartUnclassified } from './claude-prompt-turn-order'

type ClaudeTurnEndStamp = Pick<
  ClaudeLeadTurnState,
  'turnCompletedAt' | 'unclassifiedTurnCompletedAt' | 'heldTurnAnnounced' | 'unannouncedTurnEnd'
>

/**
 * Classify every lead turn end once: person turns earn `turnCompletedAt` (immediately, on late prompt, or at lease
 * expiry); cancelled turns and wakeups after an already-announced held turn never do.
 */
export function claudeHeldTurnEnd(
  state: HookListenerState,
  paneKey: string,
  end: {
    eventName: unknown
    isManualCompactCompletion: boolean
    isTaskWakeup: boolean
    resolvedStatus: ClaudePaneStatusResolution
    outcome: ClaudeLeadTurnState['outcome']
    previousLead: ClaudeLeadTurnState | undefined
  }
): ClaudeTurnEndStamp {
  const { resolvedStatus, outcome } = end
  const ownPrevious = end.previousLead?.stateBeforeWait ?? end.previousLead
  const heldTurnAnnounced =
    ownPrevious?.heldTurnAnnounced === true &&
    (end.eventName === 'UserPromptSubmit' ? end.isTaskWakeup : !end.isManualCompactCompletion)
  if (end.eventName !== 'Stop' && end.eventName !== 'StopFailure') {
    return heldTurnAnnounced ? { heldTurnAnnounced: true } : {}
  }
  if (outcome === 'cancellation') {
    return heldTurnAnnounced
      ? { unannouncedTurnEnd: true, heldTurnAnnounced: true }
      : { unannouncedTurnEnd: true }
  }
  const selfStarted = ownPrevious?.taskWakeupTurn === true
  const unclassified = outcome !== 'failure' && isClaudeTurnStartUnclassified(state, paneKey)
  if (
    isAgentStatusHeldOpenByChildWork({
      state: resolvedStatus.stateName,
      mainAgent: { state: 'done' }
    })
  ) {
    if (
      !heldTurnCountsAsFinished(
        resolvedStatus,
        outcome,
        !unclassified && selfStarted && heldTurnAnnounced
      ) ||
      // Owed notifications wake the lead within ~100ms; announcing first would duplicate completion.
      !claudePaneHasRunningChildWork(state, paneKey)
    ) {
      return heldTurnAnnounced ? { heldTurnAnnounced: true } : {}
    }
    return unclassified
      ? {
          unclassifiedTurnCompletedAt: Date.now(),
          ...(heldTurnAnnounced ? { heldTurnAnnounced: true } : {})
        }
      : {
          turnCompletedAt: Date.now(),
          ...(resolvedStatus.workingMode === 'monitoring' || heldTurnAnnounced
            ? { heldTurnAnnounced: true }
            : {})
        }
  }
  if (outcome !== 'failure' && !unclassified && selfStarted && heldTurnAnnounced) {
    return { unannouncedTurnEnd: true }
  }
  if (unclassified && heldTurnAnnounced) {
    return {
      unclassifiedTurnCompletedAt: Date.now(),
      unannouncedTurnEnd: true,
      heldTurnAnnounced: true
    }
  }
  return { turnCompletedAt: Date.now() }
}

/** Wall-clock deadline when a pending unclassified turn end defaults to a person turn. */
export function unclassifiedClaudeTurnEndDeadline(
  state: HookListenerState,
  paneKey: string
): number | undefined {
  const lead = state.claudeLeadStateByPaneKey.get(paneKey)
  const own = lead?.stateBeforeWait ?? lead
  return own?.state === 'done' && own.unclassifiedTurnCompletedAt !== undefined
    ? own.unclassifiedTurnCompletedAt + CLAUDE_OWED_TASK_NOTIFICATION_LEASE_MS
    : undefined
}

/** Promote an unclassified turn end once its lease expires without a late prompt; promptless wakeups after an announced held turn stay silent. */
export function settleExpiredUnclassifiedClaudeTurnEnd(
  state: HookListenerState,
  paneKey: string,
  now = Date.now()
): boolean {
  const lead = state.claudeLeadStateByPaneKey.get(paneKey)
  const own = lead?.stateBeforeWait ?? lead
  if (own?.state !== 'done') {
    return false
  }
  const hasRunningChildWork = claudePaneHasRunningChildWork(state, paneKey)
  if (
    own.unclassifiedTurnCompletedAt !== undefined &&
    own.unclassifiedTurnCompletedAt + CLAUDE_OWED_TASK_NOTIFICATION_LEASE_MS <= now
  ) {
    if (own.heldTurnAnnounced) {
      own.unclassifiedTurnCompletedAt = undefined
      if (!hasRunningChildWork) {
        own.unannouncedTurnEnd = true
        own.heldTurnAnnounced = undefined
      }
      return false
    }
    own.turnCompletedAt = own.unclassifiedTurnCompletedAt
    own.unclassifiedTurnCompletedAt = undefined
    own.unannouncedTurnEnd = undefined
    own.heldTurnAnnounced = hasRunningChildWork ? true : undefined
    return true
  }
  // Promptless wakeup held by an owed notification after an announced held turn settles silently on owed expiry.
  if (
    own.heldTurnAnnounced &&
    own.turnCompletedAt === undefined &&
    own.outcome !== 'failure' &&
    !hasRunningChildWork
  ) {
    own.unannouncedTurnEnd = true
    if (own.unclassifiedTurnCompletedAt === undefined) {
      own.heldTurnAnnounced = undefined
    }
  }
  return false
}
