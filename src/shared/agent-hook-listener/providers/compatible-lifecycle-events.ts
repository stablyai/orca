import { isAskUserQuestionTool } from '../../agent-status/lifecycle/agent-question-answered-intent'
import {
  normalizeAgentStatusPayload,
  type ParsedAgentStatusPayload
} from '../../agent-status/contracts/agent-status-types'
import { failedMainAgentStatus } from '../../agent-status/lifecycle/main-agent-status'
import type { HookListenerState } from '../listener-state'
import { previousDoneVerdict } from '../main-agent-turn-state'
import {
  resolvePrompt,
  resolveToolState,
  shouldIgnoreCompactContinuationUserPromptSubmit
} from '../prompt-fields'
import { extractToolFields, isNewTurnEvent } from '../provider-event-routing'
import { readString } from '../tool-input-preview'

function readCompatibleState(
  eventName: unknown,
  payload: Record<string, unknown>
): 'working' | 'waiting' | 'done' | null {
  switch (eventName) {
    case 'SessionStart':
      // Compaction restarts the session during an active turn.
      return ['startup', 'resume', 'clear', 'new'].includes(String(payload.source)) ? 'done' : null
    case 'UserPromptSubmit':
    case 'PostToolUse':
    case 'PostToolUseFailure':
      return 'working'
    case 'PreToolUse':
      return isAskUserQuestionTool(readString(payload, 'tool_name')) ? 'waiting' : 'working'
    case 'PermissionRequest':
      return 'waiting'
    case 'Stop':
    case 'StopFailure':
    case 'SessionEnd':
      return 'done'
    case 'PostCompact':
      return payload.trigger === 'manual' ? 'done' : null
    case 'Notification':
      if (
        payload.notification_type === 'permission_prompt' ||
        payload.notification_type === 'elicitation_dialog'
      ) {
        return 'waiting'
      }
      return payload.notification_type === 'idle_prompt' ? 'done' : null
    default:
      return null
  }
}

export function normalizeCompatibleLifecycleEvent(
  source: 'qoder' | 'qoder-cn' | 'codebuddy' | 'custom',
  state: HookListenerState,
  eventName: unknown,
  promptText: string,
  paneKey: string,
  hookPayload: Record<string, unknown>,
  newIdentity = false
): ParsedAgentStatusPayload | null {
  if (shouldIgnoreCompactContinuationUserPromptSubmit(eventName, promptText)) {
    return null
  }
  // CodeBuddy emits SessionStart after UserPromptSubmit, so it cannot settle a turn.
  if (source === 'codebuddy' && eventName === 'SessionStart') {
    return null
  }
  // CodeBuddy also fires PermissionRequest before auto-review allows; real prompts send Notification.
  if (source === 'codebuddy' && eventName === 'PermissionRequest') {
    return null
  }
  const stateName =
    source === 'codebuddy' && eventName === 'PreToolUse'
      ? 'working'
      : readCompatibleState(eventName, hookPayload)
  if (!stateName) {
    return null
  }
  const resetOnNewTurn = newIdentity || isNewTurnEvent(source, eventName)
  const toolFields = extractToolFields(source, eventName, hookPayload)
  if (
    source === 'codebuddy' &&
    eventName === 'Notification' &&
    hookPayload.notification_type === 'permission_prompt' &&
    hookPayload.message === 'needs your permission to use AskUserQuestion'
  ) {
    toolFields.toolName = 'AskUserQuestion'
  }
  const snapshot = resolveToolState(state, paneKey, toolFields, { resetOnNewTurn })
  // Why: idle_prompt and exit SessionEnd carry no verdict; /clear and /branch end with reason 'clear'.
  const inheritedVerdict =
    (eventName === 'SessionEnd' && hookPayload.reason !== 'clear') ||
    (eventName === 'Notification' && stateName === 'done')
      ? previousDoneVerdict(state, paneKey, source)
      : {}
  // Why: a harness-injected prompt keeps the cached one, which belongs to the previous identity.
  if (newIdentity) {
    state.lastPromptByPaneKey.delete(paneKey)
  }
  return normalizeAgentStatusPayload({
    state: stateName,
    agentType: source,
    prompt: resolvePrompt(
      state,
      paneKey,
      source === 'codebuddy' && eventName === 'Notification' ? '' : promptText,
      { resetOnNewTurn }
    ),
    toolName: snapshot.toolName,
    toolInput: snapshot.toolInput,
    interactivePrompt: snapshot.interactivePrompt,
    lastAssistantMessage: snapshot.lastAssistantMessage,
    lastAssistantMessageIsToolOutput: snapshot.lastAssistantMessageIsToolOutput,
    sessionBoundary: eventName === 'SessionStart' || eventName === 'PostCompact' ? true : undefined,
    interrupted:
      eventName === 'Stop' && hookPayload.is_interrupt === true
        ? true
        : inheritedVerdict.interrupted,
    mainAgent: eventName === 'StopFailure' ? failedMainAgentStatus() : inheritedVerdict.mainAgent
  })
}
