import {
  normalizeAgentStatusPayload,
  type ParsedAgentStatusPayload
} from '../../../agent-status/contracts/agent-status-types'
import {
  isSameAgentProcess,
  type AgentProcessIdentity
} from '../../../agent-status/process/agent-process-presence'
import { readFirstString } from '../../interactive-tool'
import type { AgentHookEventPayload } from '../../listener-event'
import type { HookListenerState } from '../../listener-state'
import type { AntigravityTranscriptOrigin } from '../../pane-provider-session'
import { resolvePrompt, resolveToolState } from '../../prompt-fields'
import { extractToolFields, isNewTurnEvent } from '../../provider-event-routing'
import { readLastUserPromptFromTranscript } from '../../transcript-lines'
import {
  antigravityTranscriptReadsPrefetched,
  prefetchedAntigravityUserPrompt
} from './antigravity-transcript-prefetch-scope'
import {
  antigravityChildWork,
  claimAntigravitySubagentParent,
  readSwarmWaitOutcome,
  reconcileAntigravityRootConversation,
  trackAntigravityChildEvent
} from './antigravity-child-work'
import { routeAntigravityConversationHook } from './antigravity-presence-lock'
import { readAntigravityRunState, type AntigravityRunState } from './antigravity-run-state'
import { readAntigravityToolCall } from './antigravity-tool-fields'
import {
  ANTIGRAVITY_TUI_CONVERSATION_EVENT,
  activeAntigravityFeedbackTool,
  isAntigravityConversationUuid,
  isAntigravityFeedbackTool,
  isAntigravityStopStillBusy,
  isAntigravitySubagentTool,
  isAntigravitySwarmWaitTool,
  resolveAntigravityActiveRoot,
  trackAntigravityBackgroundCommand,
  trackAntigravityFeedbackTool
} from './antigravity-event-rules'

/** Whether a same-conversation TUI report changes nothing, so the pane's row stays as it is. */
function keepsSameAntigravityConversation(
  status: AgentHookEventPayload | undefined,
  conversationId: string,
  incomingProcess: AgentProcessIdentity | undefined
): boolean {
  if (status?.source !== 'antigravity' || status.providerSession?.id !== conversationId) {
    return false
  }
  const owner = status.agentPresence
  if (
    status.providerSessionOnly !== true &&
    owner?.ended !== true &&
    (owner?.process !== undefined ||
      incomingProcess === undefined ||
      status.payload.state !== 'done' ||
      // An unproven sender stays unbound, so repeats over an idle boundary would republish it.
      status.payload.sessionBoundary === true)
  ) {
    return true
  }
  // An ended, dismissed, or ownerless woken row returns for a replacement process; without one, only if ended.
  return incomingProcess
    ? owner?.process !== undefined && isSameAgentProcess(owner.process, incomingProcess)
    : owner?.ended !== true
}

/** The TUI opened another conversation at idle: a session boundary, not finished work. */
function normalizeTuiConversationChange(
  state: HookListenerState,
  paneKey: string,
  hookPayload: Record<string, unknown>,
  conversationId: string | undefined,
  options?: {
    bindingStatusByPaneKey?: ReadonlyMap<string, AgentHookEventPayload>
    incomingProcess?: AgentProcessIdentity
  }
): ParsedAgentStatusPayload | null {
  const lastStatus = (options?.bindingStatusByPaneKey ?? state.lastStatusByPaneKey).get(paneKey)
  const agentState = readFirstString(hookPayload, ['agent_state', 'agentState'])
  if (
    agentState !== 'idle' ||
    !isAntigravityConversationUuid(conversationId) ||
    keepsSameAntigravityConversation(lastStatus, conversationId, options?.incomingProcess)
  ) {
    return null
  }
  state.antigravityChildWorkByPaneKey.delete(paneKey)
  state.lastPromptByPaneKey.delete(paneKey)
  return normalizeAgentStatusPayload({
    agentType: 'antigravity',
    state: 'done',
    prompt: '',
    sessionBoundary: true
  })
}

/** Clears pending idle and parking marks that a new event from the parent disproves. */
function reopenParentRun(
  state: HookListenerState,
  paneKey: string,
  eventName: unknown,
  hookPayload: Record<string, unknown>
): void {
  const work = state.antigravityChildWorkByPaneKey.get(paneKey)
  if (!work) {
    return
  }
  // The parent's busy or swarm_wait Stop may land after its last subagent's; only other parent work reopens the run.
  const stopKeepsHelpersIdle =
    eventName === 'Stop' &&
    (isAntigravityStopStillBusy(hookPayload) || work.swarmWaitParked === true)
  if (!stopKeepsHelpersIdle) {
    delete work.helpersIdleAt
  }
  if (eventName === 'PreInvocation') {
    delete work.swarmWaitParked
  }
}

function trackRootToolCall(
  state: HookListenerState,
  paneKey: string,
  eventName: unknown,
  conversationId: string | undefined,
  hookPayload: Record<string, unknown>
): void {
  const { toolName, callId, toolInputSource } = readAntigravityToolCall(hookPayload)
  if (
    conversationId &&
    (eventName === 'PreToolUse' || eventName === 'PostToolUse') &&
    isAntigravitySubagentTool(toolName)
  ) {
    claimAntigravitySubagentParent(state, paneKey, conversationId)
  }
  if (toolName === 'schedule' && (eventName === 'PreToolUse' || eventName === 'PostToolUse')) {
    antigravityChildWork(state, paneKey).scheduled = true
  }
  const swarmWait = isAntigravitySwarmWaitTool(toolName)
    ? readSwarmWaitOutcome(eventName, hookPayload)
    : undefined
  if (swarmWait === 'parked') {
    antigravityChildWork(state, paneKey).swarmWaitParked = true
  } else if (swarmWait === 'resumed') {
    delete antigravityChildWork(state, paneKey).swarmWaitParked
  }
  trackAntigravityBackgroundCommand(
    state,
    paneKey,
    eventName,
    conversationId,
    toolName,
    toolInputSource,
    hookPayload
  )
  const feedbackFields =
    eventName === 'PreToolUse' && isAntigravityFeedbackTool(toolName)
      ? extractToolFields('antigravity', eventName, hookPayload)
      : undefined
  trackAntigravityFeedbackTool(
    state,
    paneKey,
    eventName,
    conversationId,
    toolName,
    callId,
    feedbackFields?.toolInput,
    hookPayload
  )
}

function readTranscriptPrompt(transcriptPath: string): string | undefined {
  return antigravityTranscriptReadsPrefetched()
    ? prefetchedAntigravityUserPrompt(transcriptPath)?.prompt
    : readLastUserPromptFromTranscript(transcriptPath)
}

/** The parent's own ended turn, kept apart from the run its helpers or commands hold open. */
function endedMainAgent(
  { outcome, heldOpenBy }: AntigravityRunState,
  hookPayload: Record<string, unknown>
) {
  if (!outcome && !heldOpenBy) {
    return undefined
  }
  const stopError = outcome === 'failure' ? readFirstString(hookPayload, ['error']) : undefined
  return {
    state: 'done' as const,
    stateStartedAt: Date.now(),
    outcome,
    ...(stopError ? { failure: { error: 'error', message: stopError } } : {})
  }
}

export function normalizeAntigravityEvent(
  state: HookListenerState,
  eventName: unknown,
  promptText: string,
  paneKey: string,
  hookPayload: Record<string, unknown>,
  options?: {
    transcriptOrigin?: AntigravityTranscriptOrigin
    bindingStatusByPaneKey?: ReadonlyMap<string, AgentHookEventPayload>
    incomingProcess?: AgentProcessIdentity
  }
): ParsedAgentStatusPayload | null {
  const transcriptOrigin = options?.transcriptOrigin ?? 'unknown'
  const transcriptPath = readFirstString(hookPayload, ['transcriptPath', 'transcript_path'])
  const conversationId = readFirstString(hookPayload, ['conversationId', 'conversation_id'])
  if (eventName === ANTIGRAVITY_TUI_CONVERSATION_EVENT) {
    return normalizeTuiConversationChange(state, paneKey, hookPayload, conversationId, options)
  }
  const { lastStatus, existingWork, knownRootId, replaced, clearChildWork, replacedStatus } =
    resolveAntigravityActiveRoot(state, paneKey, options?.incomingProcess)
  const role = routeAntigravityConversationHook(
    hookPayload,
    conversationId,
    knownRootId,
    existingWork,
    transcriptOrigin
  )
  if (clearChildWork) {
    state.antigravityChildWorkByPaneKey.delete(paneKey)
  }
  if (role !== 'root') {
    if (role === 'child' && conversationId) {
      trackAntigravityChildEvent(
        state,
        paneKey,
        eventName,
        conversationId,
        hookPayload,
        lastStatus,
        knownRootId
      )
      if (replaced) {
        const work = state.antigravityChildWorkByPaneKey.get(paneKey)
        if (work) {
          work.replacedStatus = replacedStatus
          work.replacedProcess = options?.incomingProcess
        }
      }
    }
    return null
  }
  if (conversationId) {
    reconcileAntigravityRootConversation(state, paneKey, eventName, conversationId, lastStatus)
  }
  reopenParentRun(state, paneKey, eventName, hookPayload)
  if (replaced || eventName === 'PreInvocation') {
    state.antigravityCompletedTranscriptByPaneKey.delete(paneKey)
  } else if (
    transcriptPath &&
    eventName !== 'Stop' &&
    state.antigravityCompletedTranscriptByPaneKey.get(paneKey) === transcriptPath
  ) {
    // Ignore bookkeeping PostToolUse after Stop so finished rows do not resurrect.
    return null
  }
  trackRootToolCall(state, paneKey, eventName, conversationId, hookPayload)

  const childWork = state.antigravityChildWorkByPaneKey.get(paneKey)
  const activeFeedback = activeAntigravityFeedbackTool(childWork?.openFeedbackTools)
  const run = readAntigravityRunState(
    eventName,
    hookPayload,
    childWork,
    activeFeedback !== undefined
  )
  if (!run) {
    return null
  }

  const model =
    readFirstString(hookPayload, ['model', 'modelId', 'model_id', 'modelName']) ??
    lastStatus?.payload.model
  const resetsTurn = replaced || isNewTurnEvent('antigravity', eventName)
  // Cache prompts per turn instead of rescanning large transcripts per hook.
  const effectivePrompt =
    promptText ||
    (resetsTurn ? undefined : state.lastPromptByPaneKey.get(paneKey)) ||
    (transcriptPath ? readTranscriptPrompt(transcriptPath) : undefined) ||
    ''
  const toolUpdateFields = run.stopContinuesRun
    ? {}
    : (activeFeedback ?? extractToolFields('antigravity', eventName, hookPayload))
  const snapshot = resolveToolState(state, paneKey, toolUpdateFields, {
    resetOnNewTurn: resetsTurn
  })

  const payload = normalizeAgentStatusPayload({
    state: run.stateName,
    prompt: resolvePrompt(state, paneKey, effectivePrompt, { resetOnNewTurn: resetsTurn }),
    agentType: 'antigravity',
    ...(model ? { model } : {}),
    ...snapshot,
    ...(run.heldOpenBy === 'commands' ? { workingMode: 'monitoring' as const } : {}),
    ...(run.outcome === 'cancellation' ? { interrupted: true } : {}),
    mainAgent: endedMainAgent(run, hookPayload)
  })
  // Stop between tools or after swarm_wait keeps the run open; only a non-parked idle Stop is terminal.
  if (eventName === 'Stop' && !run.stopContinuesRun) {
    state.antigravityChildWorkByPaneKey.delete(paneKey)
    if (transcriptPath) {
      state.antigravityCompletedTranscriptByPaneKey.set(paneKey, transcriptPath)
    }
  }
  return payload
}
