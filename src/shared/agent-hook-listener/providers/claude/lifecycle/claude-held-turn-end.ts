import {
  heldTurnCountsAsFinished,
  isAgentStatusHeldOpenByChildWork
} from '../../../../agent-status/lifecycle/agent-lead-status-fold'
import type { HookListenerState } from '../../../listener-state'
import type { AgentHookEventPayload } from '../../../listener-event'
import type { ClaudeLeadTurnState } from '../../../main-agent-turn-state'
import {
  claudePaneHasRunningChildWork,
  resolveClaudePaneStatus,
  type ClaudePaneStatusResolution
} from './claude-pane-hold-evidence'
import { isClaudeTurnStartUnclassified } from './claude-prompt-turn-order'
import { AGENT_DONE_QUIET_MS } from '../../../../agent-status/lifecycle/agent-transitions'
import { normalizeClaudePromptId } from '../../../listener-limits'

/**
 * Stamp (announce now, pair the later all-clear) only a held lead turn end that already counts as finished; cancelled
 * turns earn none. Until its late prompt event arrives, a turn may be a task wakeup, whose end is never announced.
 */
export function claudeHeldTurnEnd(
  state: HookListenerState,
  paneKey: string,
  end: {
    resolvedStatus: ClaudePaneStatusResolution
    outcome: ClaudeLeadTurnState['outcome']
    /** The lead record of the turn that is ending. */
    endingTurn: Pick<ClaudeLeadTurnState, 'taskWakeupTurn' | 'turnOrigin'> | undefined
  }
): Pick<ClaudeLeadTurnState, 'turnCompletedAt' | 'unclassifiedTurnCompletedAt' | 'untoldEnd'> {
  const { resolvedStatus, outcome } = end
  if (
    outcome === 'cancellation' ||
    !isAgentStatusHeldOpenByChildWork({
      state: resolvedStatus.stateName,
      mainAgent: { state: 'done' }
    })
  ) {
    return {}
  }
  const unclassified =
    outcome !== 'failure' &&
    end.endingTurn?.turnOrigin !== 'person' &&
    isClaudeTurnStartUnclassified(state, paneKey)
  // A wakeup the person joined finishes as theirs.
  const selfStarted =
    !unclassified &&
    (end.endingTurn?.turnOrigin === 'task-wakeup' ||
      (end.endingTurn?.taskWakeupTurn === true && end.endingTurn.turnOrigin !== 'person'))
  if (
    !heldTurnCountsAsFinished(resolvedStatus, outcome, selfStarted) ||
    // Owed notifications wake the lead within ~100ms; announcing first would duplicate completion.
    !claudePaneHasRunningChildWork(state, paneKey)
  ) {
    // An end left unannounced on a turn that may be the person's is still theirs to hear.
    return end.endingTurn?.turnOrigin !== 'task-wakeup' ? { untoldEnd: true } : {}
  }
  return unclassified
    ? { unclassifiedTurnCompletedAt: Date.now(), untoldEnd: undefined }
    : { turnCompletedAt: Date.now(), untoldEnd: undefined }
}

// Why: outlasts the prompt hook's 1.5s post budget under load; a post that fails by then is spooled, not delivered live.
const CLAUDE_UNCLASSIFIED_TURN_END_GRACE_MS = 5_000

/** When a held end stops waiting for its turn's prompt event. */
export function claudeUnclassifiedTurnEndDeadline(
  lead: Pick<ClaudeLeadTurnState, 'unclassifiedTurnCompletedAt'> | undefined
): number | undefined {
  return lead?.unclassifiedTurnCompletedAt === undefined
    ? undefined
    : lead.unclassifiedTurnCompletedAt + CLAUDE_UNCLASSIFIED_TURN_END_GRACE_MS
}

/**
 * Settle a held end as a person's turn: it earns its completion only while running work still holds the ended turn.
 * One held only by an owed notification is left untold, as if its Stop had come after the work ended.
 */
export function releaseClaudeUnclassifiedTurnEnd(
  state: HookListenerState,
  paneKey: string,
  lead: ClaudeLeadTurnState
): boolean {
  const heldEnd = lead.unclassifiedTurnCompletedAt
  lead.unclassifiedTurnCompletedAt = undefined
  if (heldEnd === undefined || lead.state !== 'done') {
    return false
  }
  const resolved = resolveClaudePaneStatus(state, paneKey, lead)
  if (
    !heldTurnCountsAsFinished(resolved, lead.outcome, false) ||
    !claudePaneHasRunningChildWork(state, paneKey)
  ) {
    if (resolved.stateName === 'working' && lead.turnOrigin !== 'task-wakeup') {
      lead.untoldEnd = true
    }
    return false
  }
  lead.turnCompletedAt = heldEnd
  lead.untoldEnd = undefined
  return true
}

/**
 * A lead event that starts a turn names its origin; one before its prompt event leaves it unknown. A turn that starts
 * before the person heard their last turn end carries that news, so it is theirs. A lead's own wait asks the person.
 */
export function claudeLeadTurnStart(
  state: HookListenerState,
  paneKey: string,
  event: {
    eventName: unknown
    eventAgentId: string | undefined
    isTaskWakeup: boolean
    opensTurn: boolean
    isWaitingInducing: boolean
    committedStatusByPaneKey?: ReadonlyMap<string, AgentHookEventPayload>
  },
  previousLead: ClaudeLeadTurnState | undefined
): Pick<ClaudeLeadTurnState, 'turnOrigin'> & { stateStartedAt?: number } {
  if (event.eventAgentId !== undefined) {
    return {}
  }
  if (event.isWaitingInducing) {
    return { turnOrigin: 'person' }
  }
  const isPrompt = event.eventName === 'UserPromptSubmit'
  if (!isPrompt && !event.opensTurn) {
    // A finished wakeup can't claim a later turn whose prompt event hasn't come: one restored without its turn ids,
    // or one on a build whose hooks carry no turn ids, where the lead working again is that later turn.
    return previousLead?.state === 'done' &&
      previousLead.turnOrigin === 'task-wakeup' &&
      (isClaudeTurnStartUnclassified(state, paneKey) ||
        (event.eventName !== 'Stop' && event.eventName !== 'StopFailure'))
      ? { turnOrigin: undefined }
      : {}
  }
  const own =
    previousLead?.waitingAgentId !== undefined ? previousLead.stateBeforeWait : previousLead
  // A done row stored for this end means desktop and phone already saw its all-clear.
  const row = (event.committedStatusByPaneKey ?? state.lastStatusByPaneKey).get(paneKey)
  const alreadyTold =
    row?.payload.state === 'done' && row.payload.mainAgent?.stateStartedAt === own?.stateStartedAt
  // A held end that was never announced before the next turn starts is carried by that turn (including across child waits).
  const untoldHeld =
    own?.state === 'done' &&
    own.unclassifiedTurnCompletedAt !== undefined &&
    own.turnOrigin !== 'task-wakeup' &&
    own.outcome !== 'cancellation'
  // An unclassified start this soon retracts the person's queued finish everywhere, so it carries that news.
  const retractsPersonFinish =
    event.opensTurn &&
    !isPrompt &&
    own !== undefined &&
    own.turnOrigin !== 'task-wakeup' &&
    own.state === 'done' &&
    own.outcome !== 'cancellation' &&
    own.turnCompletedAt === undefined &&
    Date.now() - own.stateStartedAt < AGENT_DONE_QUIET_MS
  return {
    turnOrigin:
      (!alreadyTold && (previousLead?.untoldEnd || untoldHeld)) || retractsPersonFinish
        ? 'person'
        : !isPrompt
          ? undefined
          : event.isTaskWakeup
            ? 'task-wakeup'
            : 'person',
    // A turn first seen at its end ends now, not when the last one did.
    ...(own?.state === 'done' && (event.eventName === 'Stop' || event.eventName === 'StopFailure')
      ? { stateStartedAt: Date.now() }
      : {})
  }
}

/** What a lead event sets on its turn: the origin a turn start names, then any held end at a turn boundary. */
export function claudeLeadTurnFields(
  state: HookListenerState,
  paneKey: string,
  event: Parameters<typeof claudeLeadTurnStart>[2] & {
    promptId: unknown
    stopHookActive?: boolean
    isTurnBoundary: boolean
    resolvedStatus: ClaudePaneStatusResolution
    outcome: ClaudeLeadTurnState['outcome']
  },
  previousLead: ClaudeLeadTurnState | undefined
): ReturnType<typeof claudeLeadTurnStart> &
  ReturnType<typeof claudeHeldTurnEnd> &
  Pick<ClaudeLeadTurnState, 'endedTurnId' | 'endedTurnEvent'> {
  const endingTurn = previousLead?.waitingAgentId ? previousLead.stateBeforeWait : previousLead
  const leadEnd = event.eventAgentId === undefined && event.isTurnBoundary
  const promptId = normalizeClaudePromptId(event.promptId)
  // Favor replies without a prompt hook, even if a repeated wakeup Stop is announced again.
  const unidentifiedStopAfterWakeup =
    leadEnd &&
    !event.opensTurn &&
    promptId === undefined &&
    endingTurn?.state === 'done' &&
    endingTurn.turnOrigin === 'task-wakeup'
  const startFields = unidentifiedStopAfterWakeup
    ? { turnOrigin: undefined }
    : claudeLeadTurnStart(state, paneKey, event, previousLead)
  const isStopHookContinuation = event.eventName === 'Stop' && event.stopHookActive === true
  const isFailureAfterStop =
    event.eventName === 'StopFailure' && endingTurn?.endedTurnEvent !== 'StopFailure'
  // A repeated end of a turn that already ended keeps that end as it stands: no second hold, stamp or release.
  const repeated =
    endingTurn?.state === 'done' &&
    promptId !== undefined &&
    endingTurn.endedTurnId === promptId &&
    !isStopHookContinuation &&
    !isFailureAfterStop
      ? endingTurn
      : undefined
  const heldEnd = !leadEnd
    ? {}
    : repeated
      ? {
          ...(repeated.turnCompletedAt !== undefined
            ? { turnCompletedAt: repeated.turnCompletedAt }
            : {}),
          ...(repeated.unclassifiedTurnCompletedAt !== undefined
            ? { unclassifiedTurnCompletedAt: repeated.unclassifiedTurnCompletedAt }
            : {})
        }
      : claudeHeldTurnEnd(state, paneKey, {
          resolvedStatus: event.resolvedStatus,
          outcome: event.outcome,
          endingTurn: unidentifiedStopAfterWakeup
            ? undefined
            : event.opensTurn
              ? { turnOrigin: startFields.turnOrigin }
              : endingTurn
        })
  const endedTurnEvent =
    repeated?.endedTurnEvent ??
    (event.eventName === 'Stop' || event.eventName === 'StopFailure' ? event.eventName : undefined)
  return {
    ...startFields,
    ...heldEnd,
    ...(leadEnd && promptId !== undefined
      ? { endedTurnId: promptId, ...(endedTurnEvent ? { endedTurnEvent } : {}) }
      : {})
  }
}

/** Whether a lead event belongs to a task wakeup turn: a prompt says so; other events continue the turn they're in. */
export function claudeTaskWakeupTurn(
  eventName: unknown,
  isTaskWakeup: boolean,
  previousLead: Pick<ClaudeLeadTurnState, 'taskWakeupTurn'> | undefined,
  atTurnBoundary: boolean
): boolean {
  return eventName === 'UserPromptSubmit'
    ? isTaskWakeup
    : !atTurnBoundary && previousLead?.taskWakeupTurn === true
}
