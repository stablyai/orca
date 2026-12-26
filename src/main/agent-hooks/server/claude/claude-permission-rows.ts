import {
  isClaudePermissionSettledByBatch,
  isClaudePermissionSettledByReplay
} from '#shared/agent-hook-listener/claude-settled-permission-requests'
import {
  claudeHasRequestAwaitingUser,
  claudePermissionNamesToolUse,
  type ClaudeToolRequestFields
} from '#shared/agent-hook-listener/claude-tool-request-identity'
import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import type { HookListenerState } from '#shared/agent-hook-listener/listener-state'
import {
  claudeTeammateIdMatchesName,
  isClaudeChildTurnEndEvent
} from '#shared/agent-hook-listener/providers/claude/lifecycle/claude-subagent-roster'
import { isAskUserQuestionTool } from '#shared/agent-status/lifecycle/agent-question-answered-intent'
import { mainAgentStatusEqual } from '#shared/agent-status/lifecycle/main-agent-status'
import { leadReplyOf, withAcceptedReply } from '../rows/accepted-reply'
import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'

/** Retain the shell-work fact only with the main-agent observation that established it. */
export function pairedClaudeNonAgentWork(
  previous: EnrichedAgentHookEventPayload | undefined,
  next: AgentHookEventPayload
): boolean | undefined {
  if (next.claudeRunningNonAgentTask !== undefined) {
    return next.claudeRunningNonAgentTask
  }
  return previous && mainAgentStatusEqual(previous.payload.mainAgent, next.payload.mainAgent)
    ? previous.claudeRunningNonAgentTask
    : undefined
}

/** Keep main-agent progress, and the reply the lead finished with, behind a child's permission prompt so restart cannot settle live work. */
export function withHeldChildWaitMainAgent(
  previous: EnrichedAgentHookEventPayload,
  next: AgentHookEventPayload
): EnrichedAgentHookEventPayload {
  return withAcceptedReply(heldChildWaitRow(previous, next), previous, leadReplyOf(next), true)
}

function heldChildWaitRow(
  previous: EnrichedAgentHookEventPayload,
  next: AgentHookEventPayload
): EnrichedAgentHookEventPayload {
  const mainAgent = next.payload.mainAgent
  if (!previous.toolAgentId || !mainAgent) {
    return previous
  }
  const runningNonAgentTask = pairedClaudeNonAgentWork(previous, next)
  const mainAgentChanged = !mainAgentStatusEqual(previous.payload.mainAgent, mainAgent)
  const pendingWakeup = next.payload.claudeTaskWakeupPending
  const wakeupChanged = pendingWakeup !== previous.payload.claudeTaskWakeupPending
  if (
    !mainAgentChanged &&
    !wakeupChanged &&
    runningNonAgentTask === previous.claudeRunningNonAgentTask
  ) {
    return previous
  }
  const { claudeRunningNonAgentTask: _unpaired, ...unpaired } = previous
  return {
    ...unpaired,
    ...(runningNonAgentTask !== undefined
      ? { claudeRunningNonAgentTask: runningNonAgentTask }
      : {}),
    payload:
      mainAgentChanged || wakeupChanged
        ? { ...previous.payload, mainAgent, claudeTaskWakeupPending: pendingWakeup }
        : previous.payload
  }
}

export function shouldKeepClaudePermissionVisible(
  previous: EnrichedAgentHookEventPayload | undefined,
  next: AgentHookEventPayload
): boolean {
  if (previous?.restoredUnconfirmed) {
    return false
  }
  if (
    previous?.payload.agentType !== 'claude' ||
    previous.payload.state !== 'waiting' ||
    previous.hookEventName !== 'PermissionRequest' ||
    next.payload.agentType !== 'claude' ||
    next.payload.state !== 'working'
  ) {
    return false
  }
  // A new turn, by its prompt or its new prompt_id, ends the old turn's request.
  if (next.hasExplicitPrompt === true || next.opensTurn === true) {
    return false
  }
  if (isClaudePermissionOwningChildEnding(previous, next)) {
    return false
  }
  if (isClaudePermissionSettledByReplay(previous, next)) {
    return false
  }
  // Claude can deny a request itself (prompt timeout, safety check) with no Post* hook; its batch end lists it.
  if (isClaudePermissionSettledByBatch(previous, next)) {
    return false
  }
  if (isClaudePermissionResumingApprovedTool(previous, next)) {
    return false
  }
  // AskUserQuestion can arrive as PermissionRequest; only actual permissions stay sticky.
  if (isAskUserQuestionTool(previous.payload.toolName)) {
    return false
  }
  return true
}

/** States on a `working` row whether the wait before it ended itself, since another agent's hook can move the row off an open request. */
export function withPermissionSettlement(
  state: HookListenerState,
  previous: EnrichedAgentHookEventPayload | undefined,
  next: AgentHookEventPayload,
  settledByPerson: boolean
): AgentHookEventPayload {
  const settled =
    previous?.payload.agentType === 'claude' &&
    next.payload.agentType === 'claude' &&
    next.payload.state === 'working' &&
    (previous.payload.state === 'waiting'
      ? settledByPerson || isDepartedClaudePermissionSettled(state, previous, next)
      : previous.payload.permissionSettled === true)
  if (settled === (next.payload.permissionSettled === true)) {
    return next
  }
  const { permissionSettled: _stale, ...payload } = next.payload
  return { ...next, payload: settled ? { ...payload, permissionSettled: true } : payload }
}

/** Local panes read the producer, which tracks every open request. A relayed pane's producer lives on
 *  its host, so only the row's own identified PermissionRequest can vouch, and not for a subagent's
 *  request that a new turn released. */
function isDepartedClaudePermissionSettled(
  state: HookListenerState,
  waiting: EnrichedAgentHookEventPayload,
  next: AgentHookEventPayload
): boolean {
  if (waiting.restoredUnconfirmed) {
    return false
  }
  return waiting.connectionId
    ? waiting.hookEventName === 'PermissionRequest' &&
        waiting.toolUseId !== undefined &&
        (waiting.toolAgentId === undefined || !(next.hasExplicitPrompt || next.opensTurn))
    : !claudeHasRequestAwaitingUser(state, waiting.paneKey)
}

function isClaudePermissionOwningChildEnding(
  previous: EnrichedAgentHookEventPayload,
  next: AgentHookEventPayload
): boolean {
  const ownerId = previous.toolAgentId?.trim()
  if (!ownerId) {
    return false
  }
  if (isClaudeChildTurnEndEvent(next.hookEventName, next.toolAgentId)) {
    return ownerId === next.toolAgentId?.trim()
  }
  return (
    next.hookEventName === 'TeammateIdle' &&
    next.teammateName !== undefined &&
    claudeTeammateIdMatchesName(ownerId, next.teammateName)
  )
}

function isClaudePermissionResumingApprovedTool(
  previous: EnrichedAgentHookEventPayload,
  next: AgentHookEventPayload
): boolean {
  const previousToolUseId = previous.toolUseId?.trim() || undefined
  const nextToolUseId = next.toolUseId?.trim() || undefined
  const previousAgentId = previous.toolAgentId?.trim() || undefined
  const nextAgentId = next.toolAgentId?.trim() || undefined
  const hasAgentId = previousAgentId !== undefined || nextAgentId !== undefined
  const previousAgentType = previous.toolAgentType?.trim() || undefined
  const nextAgentType = next.toolAgentType?.trim() || undefined
  const hasMatchingConcreteAgentId =
    previousAgentId !== undefined && previousAgentId === nextAgentId
  const hasSameExplicitAgentType =
    !hasAgentId && previousAgentType !== undefined && previousAgentType === nextAgentType
  const sameToolName =
    previous.payload.toolName !== undefined && previous.payload.toolName === next.payload.toolName
  const sameKnownToolInput =
    previous.payload.toolInput !== undefined &&
    previous.payload.toolInput === next.payload.toolInput
  const sameUnknownInputFromConcreteAgent =
    hasMatchingConcreteAgentId &&
    previous.payload.toolInput === undefined &&
    next.payload.toolInput === undefined
  const hasMatchingToolUseId =
    previousToolUseId !== undefined && previousToolUseId === nextToolUseId
  const hasConflictingToolUseId =
    previousToolUseId !== undefined &&
    nextToolUseId !== undefined &&
    previousToolUseId !== nextToolUseId
  const sameUnknownInputFromToolUseId =
    hasMatchingToolUseId &&
    previous.payload.toolInput === undefined &&
    next.payload.toolInput === undefined

  // Failure clears tool name/input; require the exact request and owner.
  if (next.hookEventName === 'PostToolUseFailure') {
    return (
      hasMatchingToolUseId && previousAgentId === nextAgentId && previousAgentType === nextAgentType
    )
  }

  return (
    (next.hookEventName === 'PreToolUse' || next.hookEventName === 'PostToolUse') &&
    nextToolUseId !== undefined &&
    !hasConflictingToolUseId &&
    // Subagents share agent_type; concrete agent or tool-use IDs distinguish them.
    (hasMatchingConcreteAgentId || hasSameExplicitAgentType || hasMatchingToolUseId) &&
    sameToolName &&
    (sameKnownToolInput || sameUnknownInputFromConcreteAgent || sameUnknownInputFromToolUseId)
  )
}

export function shouldInheritClaudeToolUseIdForPermission(
  previous: EnrichedAgentHookEventPayload | undefined,
  next: AgentHookEventPayload
): boolean {
  if (
    previous?.restoredUnconfirmed ||
    previous?.payload.agentType !== 'claude' ||
    previous.payload.state !== 'working' ||
    previous.hookEventName !== 'PreToolUse' ||
    typeof previous.toolUseId !== 'string' ||
    previous.toolUseId.trim().length === 0 ||
    next.payload.agentType !== 'claude' ||
    next.payload.state !== 'waiting' ||
    next.hookEventName !== 'PermissionRequest' ||
    next.toolUseId !== undefined
  ) {
    return false
  }
  // Older hosts send no inferred ID; apply the listener's own matching rule to their rows.
  return claudePermissionNamesToolUse(
    claudeRowRequestFields(previous),
    claudeRowRequestFields(next)
  )
}

function claudeRowRequestFields(row: AgentHookEventPayload): ClaudeToolRequestFields {
  return {
    toolAgentId: row.toolAgentId,
    toolAgentType: row.toolAgentType,
    toolName: row.payload.toolName,
    toolInput: row.payload.toolInput
  }
}

export function attachClaudePermissionToolUseId(
  previous: EnrichedAgentHookEventPayload | undefined,
  next: AgentHookEventPayload
): AgentHookEventPayload {
  const inheritedToolUseId = previous?.toolUseId
  if (
    !shouldInheritClaudeToolUseIdForPermission(previous, next) ||
    typeof inheritedToolUseId !== 'string'
  ) {
    return next
  }
  return {
    ...next,
    // PermissionRequest omits tool_use_id; PostToolUse reuses the PreToolUse ID.
    toolUseId: inheritedToolUseId
  }
}

/** Preserve terminal joins only within one host; settlement lists vouch only for this transition. */
export function withPairedClaudeWork(
  previous: EnrichedAgentHookEventPayload | undefined,
  payload: AgentHookEventPayload
): AgentHookEventPayload {
  const {
    claudeRunningNonAgentTask: _unpaired,
    claudeSettledRequests: _settled,
    ...unpairedPayload
  } = payload
  const runningNonAgentTask = pairedClaudeNonAgentWork(previous, payload)
  return runningNonAgentTask === undefined
    ? unpairedPayload
    : { ...unpairedPayload, claudeRunningNonAgentTask: runningNonAgentTask }
}
