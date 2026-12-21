import {
  normalizeAgentStatusPayload,
  type ParsedAgentStatusPayload
} from '../../../agent-status/contracts/agent-status-types'
import { isAgentStatusHeldOpenByChildWork } from '../../../agent-status/lifecycle/agent-lead-status-fold'
import { readFirstString } from '../../interactive-tool'
import type { AntigravityChildWork } from '../../listener-event'
import type { HookListenerState } from '../../listener-state'
import type { AntigravityTranscriptOrigin } from '../../pane-provider-session'
import { resolvePrompt, resolveToolState } from '../../prompt-fields'
import { extractToolFields, isNewTurnEvent } from '../../provider-event-routing'
import { readLastUserPromptFromTranscript } from '../../transcript-lines'
import {
  antigravityTranscriptReadsPrefetched,
  prefetchedAntigravityUserPrompt
} from './antigravity-transcript-prefetch-scope'
import { routeAntigravityConversationHook } from './antigravity-presence-lock'
import { readAntigravityToolCall } from './antigravity-tool-fields'
import {
  applyAntigravityChildConversationHook,
  normalizeAntigravitySubagentLifecycleEvent
} from './antigravity-child-hook-routing'
import { antigravityRosterToSnapshots } from './antigravity-subagent-roster'
import {
  ANTIGRAVITY_TUI_CONVERSATION_EVENT,
  activeAntigravityFeedbackTool,
  isAntigravityConversationUuid,
  isAntigravityFeedbackTool,
  isAntigravityStopCanceled,
  isAntigravityStopFailed,
  isAntigravityStopStillBusy,
  isAntigravitySubagentTool,
  isAntigravitySwarmWaitTool,
  resolveAntigravityKnownRootId,
  trackAntigravityBackgroundCommand,
  trackAntigravityFeedbackTool
} from './antigravity-event-rules'

function antigravityChildWork(state: HookListenerState, paneKey: string): AntigravityChildWork {
  let work = state.antigravityChildWorkByPaneKey.get(paneKey)
  if (!work) {
    work = {}
    state.antigravityChildWorkByPaneKey.set(paneKey, work)
  }
  return work
}

export function normalizeAntigravityEvent(
  state: HookListenerState,
  eventName: unknown,
  promptText: string,
  paneKey: string,
  hookPayload: Record<string, unknown>,
  transcriptOrigin: AntigravityTranscriptOrigin = 'unknown'
): ParsedAgentStatusPayload | null {
  const transcriptPath = readFirstString(hookPayload, ['transcriptPath', 'transcript_path'])
  const conversationId = readFirstString(hookPayload, ['conversationId', 'conversation_id'])
  const existingWork = state.antigravityChildWorkByPaneKey.get(paneKey)
  const lastStatus = state.lastStatusByPaneKey.get(paneKey)
  if (eventName === ANTIGRAVITY_TUI_CONVERSATION_EVENT) {
    const agentState = readFirstString(hookPayload, ['agent_state', 'agentState'])
    if (
      agentState !== 'idle' ||
      !isAntigravityConversationUuid(conversationId) ||
      (lastStatus?.source === 'antigravity' && lastStatus.providerSession?.id === conversationId)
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
  const knownRootId = resolveAntigravityKnownRootId(state, paneKey)
  const role = routeAntigravityConversationHook(
    hookPayload,
    conversationId,
    knownRootId,
    existingWork,
    transcriptOrigin
  )
  if (role !== 'root') {
    if (role === 'child' && conversationId) {
      applyAntigravityChildConversationHook(
        antigravityChildWork(state, paneKey),
        eventName,
        conversationId,
        hookPayload,
        knownRootId,
        lastStatus?.payload.state === 'done'
      )
    }
    return null
  }
  if (
    existingWork?.subagentParent &&
    conversationId &&
    conversationId !== existingWork.subagentParent
  ) {
    delete existingWork.subagentParent
    delete existingWork.subagentParentProvisional
    delete existingWork.openSubagents
    delete existingWork.subagentRoster
    delete existingWork.swarmWaitParked
    delete existingWork.swarmWaitParkedChildren
    delete existingWork.openFeedbackTools
  } else if (
    existingWork?.openFeedbackTools &&
    conversationId &&
    lastStatus?.payload.agentType === 'antigravity' &&
    lastStatus.providerSession?.id &&
    conversationId !== lastStatus.providerSession.id
  ) {
    delete existingWork.openFeedbackTools
  }
  // Recover helper ownership across restarts when the restored row was held open by subagents.
  if (
    conversationId &&
    !state.antigravityChildWorkByPaneKey.get(paneKey)?.subagentParent &&
    lastStatus?.payload.agentType === 'antigravity' &&
    lastStatus.providerSession?.id === conversationId &&
    lastStatus.payload.workingMode !== 'monitoring' &&
    isAgentStatusHeldOpenByChildWork(lastStatus.payload)
  ) {
    const work = antigravityChildWork(state, paneKey)
    work.subagentParent = conversationId
    delete work.subagentParentProvisional
  }
  const pendingHelpersIdle = state.antigravityChildWorkByPaneKey.get(paneKey)
  // The parent's busy or swarm_wait Stop may land after its last subagent's; only other parent work reopens the run.
  if (
    pendingHelpersIdle &&
    !(
      eventName === 'Stop' &&
      (isAntigravityStopStillBusy(hookPayload) || pendingHelpersIdle.swarmWaitParked === true)
    )
  ) {
    delete pendingHelpersIdle.helpersIdleAt
  }
  if (eventName === 'PreInvocation') {
    state.antigravityCompletedTranscriptByPaneKey.delete(paneKey)
    if (pendingHelpersIdle) {
      delete pendingHelpersIdle.swarmWaitParked
    }
  } else if (
    transcriptPath &&
    eventName !== 'Stop' &&
    state.antigravityCompletedTranscriptByPaneKey.get(paneKey) === transcriptPath
  ) {
    // Ignore bookkeeping PostToolUse after Stop so finished rows do not resurrect.
    return null
  }

  if (eventName === 'SubagentStart' || eventName === 'SubagentStop') {
    return normalizeAntigravitySubagentLifecycleEvent(
      state,
      antigravityChildWork(state, paneKey),
      eventName,
      paneKey,
      conversationId,
      hookPayload
    )
  }

  const { toolName, callId: toolCallId, toolInputSource } = readAntigravityToolCall(hookPayload)
  if (
    conversationId &&
    (eventName === 'PreToolUse' || eventName === 'PostToolUse') &&
    isAntigravitySubagentTool(toolName)
  ) {
    const work = antigravityChildWork(state, paneKey)
    work.subagentParent = conversationId
    delete work.subagentParentProvisional
  }
  if (isAntigravitySwarmWaitTool(toolName)) {
    if (eventName === 'PreToolUse') {
      antigravityChildWork(state, paneKey).swarmWaitParked = true
    } else if (eventName === 'PostToolUse') {
      const work = antigravityChildWork(state, paneKey)
      // A failed or invalid swarm_wait lets the turn continue instead of parking on Stop.
      if (readFirstString(hookPayload, ['error'])) {
        delete work.swarmWaitParked
      } else {
        work.swarmWaitParked = true
      }
    }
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
    toolCallId,
    feedbackFields?.toolInput,
    hookPayload
  )

  const stopStillBusy = eventName === 'Stop' && isAntigravityStopStillBusy(hookPayload)
  const stopFailed = eventName === 'Stop' && isAntigravityStopFailed(hookPayload)
  const stopCanceled = eventName === 'Stop' && isAntigravityStopCanceled(hookPayload)
  const childWork = state.antigravityChildWorkByPaneKey.get(paneKey)
  const activeFeedback = activeAntigravityFeedbackTool(childWork?.openFeedbackTools)
  // swarm_wait ends the coordinator's turn via TERMINAL_CUSTOM_HOOK while waiting for swarm posts;
  // it can report fullyIdle=true even though the swarm is not finished.
  const stopParkedBySwarmWait =
    eventName === 'Stop' && childWork?.swarmWaitParked === true && !stopFailed && !stopCanceled
  const stopContinuesRun = stopStillBusy || stopParkedBySwarmWait
  // agy ends the parent's turn with fullyIdle=false while its helpers run, or on swarm_wait while
  // parked for swarm posts; either way helpers hold the pane open.
  const heldOpenByHelpers =
    stopParkedBySwarmWait ||
    (stopStillBusy && !stopFailed && childWork?.subagentParent !== undefined)
  // A backgrounded command holds it the same way, as monitoring so silence can still bound it.
  const heldOpenByCommands =
    stopStillBusy && !stopFailed && !heldOpenByHelpers && (childWork?.commands?.size ?? 0) > 0
  const stateName =
    eventName === 'Stop'
      ? stopContinuesRun
        ? 'working'
        : 'done'
      : eventName === 'PreInvocation' ||
          eventName === 'PostInvocation' ||
          eventName === 'PreToolUse' ||
          eventName === 'PostToolUse'
        ? activeFeedback
          ? 'waiting'
          : 'working'
        : null

  if (!stateName) {
    return null
  }

  const failed = stateName === 'done' && stopFailed
  const canceled = stateName === 'done' && stopCanceled
  const stopError = failed ? readFirstString(hookPayload, ['error']) : undefined
  const model =
    readFirstString(hookPayload, ['model', 'modelId', 'model_id', 'modelName']) ??
    (lastStatus?.payload.agentType === 'antigravity' ? lastStatus.payload.model : undefined)
  const resetsTurn = isNewTurnEvent('antigravity', eventName)
  // Cache prompts per turn instead of rescanning large transcripts per hook.
  const effectivePrompt =
    promptText ||
    (resetsTurn ? undefined : state.lastPromptByPaneKey.get(paneKey)) ||
    (transcriptPath
      ? antigravityTranscriptReadsPrefetched()
        ? prefetchedAntigravityUserPrompt(transcriptPath)?.prompt
        : readLastUserPromptFromTranscript(transcriptPath)
      : undefined) ||
    ''
  const toolUpdateFields = stopContinuesRun
    ? {}
    : (activeFeedback ?? extractToolFields('antigravity', eventName, hookPayload))
  const snapshot = resolveToolState(state, paneKey, toolUpdateFields, {
    resetOnNewTurn: resetsTurn
  })

  const payload = normalizeAgentStatusPayload({
    state: stateName,
    prompt: resolvePrompt(state, paneKey, effectivePrompt, { resetOnNewTurn: resetsTurn }),
    agentType: 'antigravity',
    ...(model ? { model } : {}),
    ...snapshot,
    subagents:
      stateName === 'done' ? undefined : antigravityRosterToSnapshots(childWork?.subagentRoster),
    ...(heldOpenByCommands ? { workingMode: 'monitoring' as const } : {}),
    ...(canceled ? { interrupted: true } : {}),
    mainAgent:
      failed || canceled || heldOpenByHelpers || heldOpenByCommands
        ? {
            state: 'done',
            stateStartedAt: Date.now(),
            outcome: failed ? 'failure' : canceled ? 'cancellation' : undefined,
            ...(stopError ? { failure: { error: 'error', message: stopError } } : {})
          }
        : undefined
  })
  // Stop between tools or after swarm_wait keeps the run open; only a non-parked idle Stop is terminal.
  if (eventName === 'Stop' && !stopContinuesRun) {
    state.antigravityChildWorkByPaneKey.delete(paneKey)
    if (transcriptPath) {
      state.antigravityCompletedTranscriptByPaneKey.set(paneKey, transcriptPath)
    }
  }
  return payload
}
