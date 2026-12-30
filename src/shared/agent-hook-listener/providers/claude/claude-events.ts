import type { ParsedAgentStatusPayload } from '../../../agent-status/contracts/agent-status-types'
import { isAskUserQuestionTool } from '../../../agent-status/lifecycle/agent-question-answered-intent'
import { readClaudeBackgroundAgentTasks } from './background-tasks/claude-background-task-inventory'
import {
  claudeRosterHasRuntimeWorkingSubagent,
  foldClaudeBackgroundTasksIntoRoster,
  isClaudeChildTurnEndEvent,
  upsertWorkingClaudeSubagent
} from './lifecycle/claude-subagent-roster'
import type { HookListenerState } from '../../listener-state'
import type { ClaudeLeadTurnState } from '../../main-agent-turn-state'
import { readFirstString } from '../../interactive-tool'
import { shouldIgnoreCompactContinuationUserPromptSubmit } from '../../prompt-fields'
import { readString } from '../../tool-input-preview'
import {
  buildClaudeCachedLeadStatusPayload,
  normalizeClaudeSubagentLifecycleEvent
} from './lifecycle/claude-lifecycle-events'
import {
  getOrCreateClaudeSubagentRoster,
  readClaudeLeadModel,
  setClaudeMainAgentTurnState,
  voidClaimsOfReplacedClaudeSession
} from './lifecycle/claude-roster-state'
import { resolveClaudePaneStatus } from './lifecycle/claude-pane-hold-evidence'
import { buildClaudeStatusPayload } from './lifecycle/claude-status-build'
import {
  claudeStateBeforeWait,
  claudeWaitRequest,
  settleClaudeToolBatch
} from './lifecycle/claude-tool-request-wait'
import { trackClaudeTaskNotificationDelivery } from './background-tasks/claude-task-notification-delivery'
import { recordClaudeTeammateSpawn } from './lifecycle/claude-teammate-spawn'
import { settleLateClaudePromptSubmit } from './lifecycle/claude-late-prompt-submit'
import { CLAUDE_LATE_PROMPT_SUBMIT_EVENT } from './lifecycle/claude-prompt-turn-order'
import { claudeHeldTurnEnd } from './lifecycle/claude-held-turn-end'
import { normalizeClaudeSessionStart } from './lifecycle/claude-session-start-event'
import {
  dropUnconfirmedClaudeSubagents,
  isHeldOnlyByRestoredClaudeSubagents,
  isLeadAwaitingQuestionAnswer,
  isParallelClaudePollStart,
  isParallelClaudeToolCompletion,
  readClaudeTurnVerdict,
  readClaudeUntypedHold,
  recordClaudeLeadBackgroundWork
} from './lifecycle/claude-turn-boundary'
import {
  isClaudePluginToolCall,
  isClaudeToolEvent,
  reportedClaudeStateName,
  restatePluginToolCall
} from './lifecycle/claude-tool-events'

const CLAUDE_HOOK_AGENT_ID_PREFIX = 'hook-agent-'

/** Claude Code helpers send untyped tool hooks but no end event, so their row would stay working. Qwen Code omits `agent_type` for real children too. */
function isClaudeSubagentToolEvent(
  state: HookListenerState,
  paneKey: string,
  agentId: string,
  hookPayload: Record<string, unknown>,
  childToolsCarryAgentType: boolean
): boolean {
  if (agentId.startsWith(CLAUDE_HOOK_AGENT_ID_PREFIX)) {
    return false
  }
  return (
    !childToolsCarryAgentType ||
    readString(hookPayload, 'agent_type') !== undefined ||
    state.claudeSubagentRosterByPaneKey.get(paneKey)?.has(agentId) === true ||
    state.claudeLaunchedBackgroundTasksByPaneKey.get(paneKey)?.get(agentId)?.kind === 'agent'
  )
}

/** Clears a settled wait and restores the displaced lead; inventing working cannot later fold back to done. */
function endClaudeWait(
  state: HookListenerState,
  eventName: unknown,
  promptText: string,
  paneKey: string,
  hookPayload: Record<string, unknown>,
  waitingLead: ClaudeLeadTurnState
): ParsedAgentStatusPayload | null {
  const restored = setClaudeMainAgentTurnState(
    state,
    paneKey,
    waitingLead.stateBeforeWait ?? { state: 'working' }
  )
  return buildClaudeStatusPayload(state, eventName, promptText, paneKey, hookPayload, {
    ...resolveClaudePaneStatus(state, paneKey, restored),
    updateToolSnapshot: true
  })
}

export function normalizeClaudeEvent(
  state: HookListenerState,
  eventName: unknown,
  promptText: string,
  paneKey: string,
  hookPayload: Record<string, unknown>,
  {
    opensTurn = false,
    childToolsCarryAgentType = true
  }: { opensTurn?: boolean; childToolsCarryAgentType?: boolean } = {}
): ParsedAgentStatusPayload | null {
  const eventAgentId = readString(hookPayload, 'agent_id')
  if (
    eventName === 'SubagentStart' ||
    eventName === 'TeammateIdle' ||
    isClaudeChildTurnEndEvent(eventName, eventAgentId)
  ) {
    return normalizeClaudeSubagentLifecycleEvent(state, eventName, paneKey, hookPayload)
  }
  voidClaimsOfReplacedClaudeSession(state, eventName, eventAgentId, paneKey, hookPayload)
  const leadModel = eventAgentId === undefined ? readClaudeLeadModel(hookPayload) : undefined
  if (eventName === CLAUDE_LATE_PROMPT_SUBMIT_EVENT) {
    return settleLateClaudePromptSubmit(state, promptText, paneKey, hookPayload)
  }
  if (eventName === 'SessionStart') {
    return normalizeClaudeSessionStart(
      state,
      promptText,
      paneKey,
      hookPayload,
      eventAgentId,
      leadModel
    )
  }
  const previousLead = state.claudeLeadStateByPaneKey.get(paneKey)
  // Only Stop/StopFailure carries a turn verdict; cancellation never retires surviving shell/cron/subagent work.
  const isTurnBoundary = eventName === 'Stop' || eventName === 'StopFailure'
  const { outcome, failure } = readClaudeTurnVerdict(
    eventName,
    hookPayload,
    eventAgentId === undefined,
    opensTurn ? undefined : previousLead?.outcome
  )
  const backgroundTasks = readClaudeBackgroundAgentTasks(hookPayload)
  const isTaskWakeup =
    eventAgentId === undefined &&
    trackClaudeTaskNotificationDelivery(state, paneKey, eventName, hookPayload, backgroundTasks)
  if (eventName === 'PostToolUse' && eventAgentId === undefined) {
    recordClaudeTeammateSpawn(state, paneKey, hookPayload)
  }
  if (shouldIgnoreCompactContinuationUserPromptSubmit(eventName, promptText)) {
    return null
  }

  // AskUserQuestion blocks on PreToolUse as well as PermissionRequest; both need human attention.
  const eventToolName = readString(hookPayload, 'tool_name')
  const isAskUserQuestionWait =
    (eventName === 'PreToolUse' || eventName === 'PermissionRequest') &&
    isAskUserQuestionTool(eventToolName)
  const isAskUserQuestion = eventName === 'PreToolUse' && isAskUserQuestionWait
  // Why: plugins can call tools after Stop (#43998); the event stays accepted for tool hooks but does not change status.
  const restated = restatePluginToolCall(
    state,
    eventName,
    promptText,
    paneKey,
    hookPayload,
    isAskUserQuestion
  )
  if (restated) {
    return restated.payload
  }
  // Manual PostCompact ends at idle without Stop; auto compaction stays in-turn, and PreCompact alone can be aborted (STA-2915).
  const isManualCompactCompletion = eventName === 'PostCompact' && hookPayload.trigger === 'manual'
  // An answered MCP dialog restores the displaced state; a server can elicit outside any turn.
  if (eventName === 'ElicitationResult') {
    if (previousLead?.state !== 'waiting' || previousLead.waitingAgentId !== eventAgentId) {
      return null
    }
    return endClaudeWait(state, eventName, promptText, paneKey, hookPayload, previousLead)
  }
  if (eventName === 'PostToolBatch') {
    return settleClaudeToolBatch(state, eventName, promptText, paneKey, hookPayload, eventAgentId)
  }
  const reportedStateName = reportedClaudeStateName(
    eventName,
    isAskUserQuestion,
    isTurnBoundary,
    isManualCompactCompletion
  )

  if (!reportedStateName) {
    return null
  }
  if (eventAgentId === undefined) {
    recordClaudeLeadBackgroundWork(
      state,
      paneKey,
      backgroundTasks,
      hookPayload['session_crons'],
      isTurnBoundary
    )
  }

  const eventToolUseId = readFirstString(hookPayload, ['tool_use_id', 'toolUseId'])
  if (
    eventAgentId === undefined &&
    isLeadAwaitingQuestionAnswer(state, paneKey, previousLead) &&
    // A question left open by an earlier turn or by a subagent is not one this Poll waits for.
    ((!opensTurn &&
      previousLead.waitingAgentId === undefined &&
      isParallelClaudePollStart(eventName, eventToolName, previousLead.waitingToolUseId)) ||
      isParallelClaudeToolCompletion(eventName, eventToolUseId, previousLead.waitingToolUseId))
  ) {
    return buildClaudeCachedLeadStatusPayload(state, eventName, paneKey, hookPayload)
  }

  // Child tools update their roster only, except child-induced waits and that child's next activity clearing its wait.
  const isWaitingInducing = reportedStateName === 'waiting'
  const subagentOriginId =
    !isWaitingInducing && isClaudeToolEvent(eventName) ? eventAgentId : undefined
  if (
    eventAgentId &&
    (subagentOriginId || isWaitingInducing) &&
    isClaudeSubagentToolEvent(state, paneKey, eventAgentId, hookPayload, childToolsCarryAgentType)
  ) {
    upsertWorkingClaudeSubagent(
      getOrCreateClaudeSubagentRoster(state, paneKey),
      eventAgentId,
      { agentType: readString(hookPayload, 'agent_type') },
      Date.now()
    )
  }
  const lead = state.claudeLeadStateByPaneKey.get(paneKey)
  if (subagentOriginId && lead?.state === 'waiting' && lead.waitingAgentId === subagentOriginId) {
    if (
      isParallelClaudeToolCompletion(eventName, eventToolUseId, lead.waitingToolUseId) ||
      (isParallelClaudePollStart(eventName, eventToolName, lead.waitingToolUseId) &&
        isLeadAwaitingQuestionAnswer(state, paneKey, lead))
    ) {
      // Restating the wait would replace the prompt row a receiver holds against other agents.
      return null
    }
    return endClaudeWait(state, eventName, promptText, paneKey, hookPayload, lead)
  }

  // Even untracked children cannot own lead state/background evidence.
  if (eventAgentId && !isWaitingInducing) {
    return buildClaudeCachedLeadStatusPayload(state, eventName, paneKey, hookPayload, {
      workingChildEvidence: claudeRosterHasRuntimeWorkingSubagent(
        state.claudeSubagentRosterByPaneKey.get(paneKey)
      )
    })
  }

  // Teammates can report running while idle; trust only unambiguous background_tasks entries and retain tracking for older builds.
  if (isTurnBoundary && eventAgentId === undefined && backgroundTasks.present) {
    foldClaudeBackgroundTasksIntoRoster(
      getOrCreateClaudeSubagentRoster(state, paneKey),
      backgroundTasks.tasks,
      Date.now(),
      { inventoryComplete: !backgroundTasks.truncated }
    )
  }
  const stateBeforeWait = claudeStateBeforeWait(
    eventName,
    isWaitingInducing,
    eventAgentId,
    isClaudePluginToolCall(hookPayload),
    previousLead
  )

  if (isManualCompactCompletion) {
    dropUnconfirmedClaudeSubagents(state, paneKey)
  }

  const taskWakeupTurn =
    eventName === 'UserPromptSubmit'
      ? isTaskWakeup
      : !opensTurn &&
        !isTurnBoundary &&
        !isManualCompactCompletion &&
        previousLead?.taskWakeupTurn === true
  const resolvedStatus = resolveClaudePaneStatus(state, paneKey, {
    state: reportedStateName,
    ...(taskWakeupTurn ? { taskWakeupTurn: true as const } : {})
  })
  // Reuse resolved state for compact ownership instead of folding twice (#15202).
  const effectiveState = resolvedStatus.stateName
  const ownPreviousLead = previousLead?.waitingAgentId ? previousLead.stateBeforeWait : previousLead
  const heldEnd =
    eventAgentId === undefined && isTurnBoundary
      ? claudeHeldTurnEnd(state, paneKey, {
          resolvedStatus,
          outcome,
          selfStarted: ownPreviousLead?.taskWakeupTurn === true
        })
      : {}

  setClaudeMainAgentTurnState(state, paneKey, {
    state: reportedStateName,
    ...(taskWakeupTurn ? { taskWakeupTurn: true as const } : {}),
    ...(outcome ? { outcome } : {}),
    ...(failure ? { failure } : {}),
    ...(isWaitingInducing && eventAgentId ? { waitingAgentId: eventAgentId } : {}),
    ...claudeWaitRequest(eventName, isAskUserQuestionWait, eventToolUseId, previousLead),
    ...(stateBeforeWait ? { stateBeforeWait } : {}),
    ...heldEnd,
    model: leadModel
  })

  if (
    isTurnBoundary &&
    eventAgentId === undefined &&
    resolvedStatus.stateName === 'working' &&
    isHeldOnlyByRestoredClaudeSubagents(state, paneKey)
  ) {
    // Legacy/partial Stop confirms lead only; snapshot children remain unconfirmed.
    state.claudeUnconfirmedRestoredStatusPaneKeys.add(paneKey)
  }

  if (isManualCompactCompletion && effectiveState !== 'done') {
    // Compact clears or stays silent; live work must not gain a fresh clock or lose restoredUnconfirmed from an unrelated compact.
    return null
  }

  return buildClaudeStatusPayload(state, eventName, promptText, paneKey, hookPayload, {
    ...resolvedStatus,
    updateToolSnapshot: true,
    opensTurn,
    // Compact is a session boundary, never work eligible for completion notifications/automation.
    sessionBoundary: isManualCompactCompletion ? true : undefined,
    hasEarlierTurns: isManualCompactCompletion,
    claudeUntypedHold:
      outcome === 'failure'
        ? readClaudeUntypedHold(eventName, hookPayload, eventAgentId === undefined)
        : undefined
  })
}
