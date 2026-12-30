import { isClaudeAccountOnHoldText } from '#shared/program-status/claude-refused-report'
import type { readClaudeBackgroundAgentTasks } from '../background-tasks/claude-background-task-inventory'
import { isAskUserQuestionTool } from '../../../../agent-status/lifecycle/agent-question-answered-intent'
import type { HookListenerState } from '../../../listener-state'
import type { ClaudeLeadTurnState } from '../../../main-agent-turn-state'
import { readString } from '../../../tool-input-preview'
import { claudeRowHasUnlistedLiveWork } from './claude-pane-hold-evidence'
import { updateClaudeRunningNonAgentTask } from './claude-roster-state'
import {
  claudeRosterHasRestoredSnapshotSubagent,
  claudeRosterHasRuntimeWorkingSubagent,
  reapUnconfirmedRestoredClaudeSubagents
} from './claude-subagent-roster'

/** How an event says its turn ended; empty when it ends none or the outcome is unknown. */
export function readClaudeTurnVerdict(
  eventName: unknown,
  hookPayload: Record<string, unknown>,
  isLeadEvent: boolean,
  priorOutcome: ClaudeLeadTurnState['outcome']
): Pick<ClaudeLeadTurnState, 'outcome' | 'failure'> {
  if (eventName !== 'Stop' && eventName !== 'StopFailure') {
    return {}
  }
  // Plain Stop has unknown outcome. Carry inferred cancellation; is_interrupt remains a secondary source for supporting builds.
  if ((isLeadEvent && hookPayload['is_interrupt'] === true) || priorOutcome === 'cancellation') {
    return { outcome: 'cancellation' }
  }
  if (eventName === 'Stop') {
    return {}
  }
  // StopFailure names why the turn failed (`rate_limit`, `authentication_failed`, ...) and says it.
  const error = readString(hookPayload, 'error')
  const message = error && readString(hookPayload, 'last_assistant_message')
  return {
    outcome: 'failure',
    ...(error ? { failure: { error, ...(message ? { message } : {}) } } : {})
  }
}

/** Untyped lead StopFailure hold text, private to terminal recovery so public failures stay unchanged. */
export const readClaudeUntypedHold = (
  eventName: unknown,
  hookPayload: Record<string, unknown>,
  isLeadEvent: boolean
): string | undefined =>
  eventName === 'StopFailure' && isLeadEvent && !readString(hookPayload, 'error')
    ? [
        readString(hookPayload, 'error_details'),
        readString(hookPayload, 'last_assistant_message')
      ].find(isClaudeAccountOnHoldText)
    : undefined

/** A tool that ended beside the one a prompt waits on; it must not dismiss that prompt. */
export function isParallelClaudeToolCompletion(
  eventName: unknown,
  eventToolUseId: string | undefined,
  waitingToolUseId: string | undefined
): boolean {
  return (
    (eventName === 'PostToolUse' || eventName === 'PostToolUseFailure') &&
    waitingToolUseId !== undefined &&
    eventToolUseId !== undefined &&
    eventToolUseId !== waitingToolUseId
  )
}

/** Code Mode's Poll only waits for a running script, which can be the one asking, so it answers no question (#95499). */
export function isParallelClaudePollStart(
  eventName: unknown,
  eventToolName: string | undefined,
  waitingToolUseId: string | undefined
): boolean {
  // An MCP dialog's wait has no id, and the last tool can still name an answered question.
  return eventName === 'PreToolUse' && eventToolName === 'Poll' && waitingToolUseId !== undefined
}

export function isLeadAwaitingQuestionAnswer(
  state: HookListenerState,
  paneKey: string,
  lead: ClaudeLeadTurnState | undefined
): lead is ClaudeLeadTurnState {
  return (
    lead?.state === 'waiting' &&
    isAskUserQuestionTool(state.lastToolByPaneKey.get(paneKey)?.toolName)
  )
}

/** Records the background tasks and session crons a main-agent event lists. */
export function recordClaudeLeadBackgroundWork(
  state: HookListenerState,
  paneKey: string,
  backgroundTasks: ReturnType<typeof readClaudeBackgroundAgentTasks>,
  sessionCrons: unknown,
  isTurnBoundary: boolean
): void {
  if (backgroundTasks.present) {
    updateClaudeRunningNonAgentTask(state, paneKey, backgroundTasks.runningNonAgentTasks)
  }
  if (Array.isArray(sessionCrons) && sessionCrons.length > 0) {
    state.claudeActiveSessionCronPaneKeys.add(paneKey)
  } else if (Array.isArray(sessionCrons) || (isTurnBoundary && backgroundTasks.present)) {
    // Why: current Claude may omit an empty cron inventory while still emitting background_tasks.
    state.claudeActiveSessionCronPaneKeys.delete(paneKey)
  }
}

/** Manual compact invalidates snapshot-only child liveness; confirmed children/shells/crons still hold the pane (STA-2915). */
export function dropUnconfirmedClaudeSubagents(state: HookListenerState, paneKey: string): void {
  const roster = state.claudeSubagentRosterByPaneKey.get(paneKey)
  if (roster && reapUnconfirmedRestoredClaudeSubagents(roster) && roster.size === 0) {
    state.claudeSubagentRosterByPaneKey.delete(paneKey)
  }
}

/** Whether only children restored from a snapshot, which this Stop did not confirm, hold the pane. */
export function isHeldOnlyByRestoredClaudeSubagents(
  state: HookListenerState,
  paneKey: string
): boolean {
  const roster = state.claudeSubagentRosterByPaneKey.get(paneKey)
  return (
    claudeRosterHasRestoredSnapshotSubagent(roster) &&
    !claudeRosterHasRuntimeWorkingSubagent(roster) &&
    !claudeRowHasUnlistedLiveWork(state, paneKey)
  )
}
