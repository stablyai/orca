import type { ParsedAgentStatusPayload } from '../../../../agent-status/contracts/agent-status-types'
import { readClaudeBatchSettledRequests } from '../../../claude-settled-permission-requests'
import {
  claudeHasOpenElicitation,
  claudeHasRequestAwaitingUser
} from '../../../claude-tool-request-identity'
import { readFirstString } from '../../../interactive-tool'
import type { HookListenerState } from '../../../listener-state'
import type { ClaudeLeadTurnState } from '../../../main-agent-turn-state'
import { readString } from '../../../tool-input-preview'
import { buildClaudeCachedLeadStatusPayload } from './claude-lifecycle-events'
import { resolveClaudePaneStatus } from './claude-pane-hold-evidence'
import { setClaudeMainAgentTurnState } from './claude-roster-state'
import { buildClaudeStatusPayload } from './claude-status-build'
import { isClaudePluginToolUseId, isClaudeToolResult } from './claude-tool-events'
import {
  isLeadAwaitingQuestionAnswer,
  isParallelClaudeToolCompletion
} from './claude-turn-boundary'

/** A batch end proves its listed requests ended, not that the owner's current prompt did or that work began. */
export function settleClaudeToolBatch(
  state: HookListenerState,
  eventName: unknown,
  promptText: string,
  paneKey: string,
  hookPayload: Record<string, unknown>,
  eventAgentId: string | undefined
): ParsedAgentStatusPayload | null {
  // Until overlapping prompts are tracked one by one, leave every held row alone while another still waits.
  if (claudeHasRequestAwaitingUser(state, paneKey)) {
    return null
  }
  const settledRequests = readClaudeBatchSettledRequests(hookPayload)
  const lead = state.claudeLeadStateByPaneKey.get(paneKey)
  const waitingToolUseId = lead?.state === 'waiting' ? lead.waitingToolUseId : undefined
  const settlesWait =
    waitingToolUseId !== undefined &&
    lead?.waitingAgentId === eventAgentId &&
    settledRequests?.some((request) => request.toolUseId === waitingToolUseId) === true
  if (!settlesWait || !lead) {
    // Restating a wait would replace a prompt row a receiver holds; elsewhere the batch reaches its hold.
    if (lead?.state === 'waiting') {
      return null
    }
    const leadToolBatchEnded =
      eventAgentId === undefined &&
      settledRequests?.some((request) => !isClaudePluginToolUseId(request.toolUseId)) === true
    return buildClaudeCachedLeadStatusPayload(
      state,
      eventName,
      paneKey,
      hookPayload,
      leadToolBatchEnded ? { leadToolBatchEnded: true } : undefined
    )
  }
  const restored = setClaudeMainAgentTurnState(
    state,
    paneKey,
    lead.stateBeforeWait ?? {
      state: 'working',
      ...(lead.taskWakeupTurn ? { taskWakeupTurn: true as const } : {})
    }
  )
  return buildClaudeStatusPayload(state, eventName, promptText, paneKey, hookPayload, {
    ...resolveClaudePaneStatus(state, paneKey, restored),
    updateToolSnapshot: true
  })
}

/** A tool result, late or from a parallel call, for another call than the one the pane waits on. */
export function isResultOfAnotherClaudeCall(
  state: HookListenerState,
  eventName: unknown,
  paneKey: string,
  hookPayload: Record<string, unknown>,
  { waitingToolUseId }: ClaudeLeadTurnState
): boolean {
  const toolUseId = readFirstString(hookPayload, ['tool_use_id', 'toolUseId'])
  if (waitingToolUseId !== undefined) {
    return isParallelClaudeToolCompletion(eventName, toolUseId, waitingToolUseId)
  }
  // Only an MCP call can own a dialog, so another tool's result never answers it.
  return (
    toolUseId !== undefined &&
    isClaudeToolResult(eventName) &&
    claudeHasOpenElicitation(state, paneKey) &&
    readString(hookPayload, 'tool_name')?.startsWith('mcp__') !== true
  )
}

/** Keeps the pane's wait when a lead result is for another call. */
export function restateWaitOnAnotherClaudeCall(
  state: HookListenerState,
  eventName: unknown,
  paneKey: string,
  hookPayload: Record<string, unknown>
): { payload: ParsedAgentStatusPayload | null } | null {
  const lead = state.claudeLeadStateByPaneKey.get(paneKey)
  if (
    lead?.state !== 'waiting' ||
    readString(hookPayload, 'agent_id') !== undefined ||
    !isResultOfAnotherClaudeCall(state, eventName, paneKey, hookPayload, lead)
  ) {
    return null
  }
  const waitsOnPermission =
    lead.waitingToolUseId !== undefined && !isLeadAwaitingQuestionAnswer(state, paneKey, lead)
  if (waitsOnPermission) {
    // Receivers hold a permission row only against a working one.
    return {
      payload: buildClaudeStatusPayload(state, eventName, '', paneKey, hookPayload, {
        ...resolveClaudePaneStatus(state, paneKey, { ...lead, state: 'working' }),
        updateToolSnapshot: false
      })
    }
  }
  return { payload: buildClaudeCachedLeadStatusPayload(state, eventName, paneKey, hookPayload) }
}

/** The request a new wait belongs to; an Elicitation after a permission must not inherit its ID. */
export function claudeWaitRequest(
  eventName: unknown,
  isAskUserQuestionWait: boolean,
  eventToolUseId: string | undefined,
  previousLead: ClaudeLeadTurnState | undefined
): Pick<ClaudeLeadTurnState, 'waitingToolUseId'> {
  const waitingToolUseId = isAskUserQuestionWait
    ? (eventToolUseId ?? previousLead?.waitingToolUseId)
    : eventName === 'PermissionRequest'
      ? eventToolUseId
      : undefined
  return waitingToolUseId !== undefined ? { waitingToolUseId } : {}
}

/** Stashes the displaced lead state for child, elicitation, or plugin-tool waits so clearing them never invents work. */
export function claudeStateBeforeWait(
  eventName: unknown,
  isWaitingInducing: boolean,
  eventAgentId: string | undefined,
  isPluginTool: boolean,
  previousLead: ClaudeLeadTurnState | undefined
): ClaudeLeadTurnState['stateBeforeWait'] {
  const isPluginWait = isWaitingInducing && isPluginTool
  if ((eventName === 'Elicitation' || isPluginWait) && !previousLead) {
    return { state: 'done' as const, stateStartedAt: Date.now() }
  }
  if (
    !isWaitingInducing ||
    !(eventAgentId || eventName === 'Elicitation' || isPluginWait) ||
    !previousLead
  ) {
    return undefined
  }
  if (previousLead.state === 'waiting') {
    return previousLead.stateBeforeWait
  }
  return {
    state: previousLead.state,
    ...(previousLead.outcome ? { outcome: previousLead.outcome } : {}),
    ...(previousLead.failure ? { failure: previousLead.failure } : {}),
    stateStartedAt: previousLead.stateStartedAt,
    ...(previousLead.taskWakeupTurn ? { taskWakeupTurn: true as const } : {}),
    ...(previousLead.turnCompletedAt !== undefined
      ? { turnCompletedAt: previousLead.turnCompletedAt }
      : {})
  }
}
