import {
  normalizeAgentStatusPayload,
  type AgentStatusState,
  type ParsedAgentStatusPayload
} from '../../../agent-status/contracts/agent-status-types'
import { clearPaneTurnCacheState, type HookListenerState } from '../../listener-state'
import { resolvePrompt, resolveToolState } from '../../prompt-fields'
import { extractToolFields, isNewTurnEvent } from '../../provider-event-routing'
import { readString } from '../../tool-input-preview'

// Orca's bridge module in `~/.zenagent/extensions` emits Claude-shaped lifecycle names, so only the
// state mapping is agent-specific; SessionStart stays idle and merely clears the pane's caches.
const ZEN_EVENT_STATES: Record<string, AgentStatusState> = {
  UserPromptSubmit: 'working',
  PreToolUse: 'working',
  PostToolUse: 'working',
  PostToolUseFailure: 'working',
  Stop: 'done'
}

export function normalizeZenEvent(
  state: HookListenerState,
  eventName: unknown,
  promptText: string,
  paneKey: string,
  hookPayload: Record<string, unknown>
): ParsedAgentStatusPayload | null {
  if (eventName === 'SessionStart') {
    clearPaneTurnCacheState(state, paneKey)
    return null
  }

  const stateName = ZEN_EVENT_STATES[String(eventName)]
  if (!stateName) {
    return null
  }

  const resetOnNewTurn = isNewTurnEvent('zen', eventName)
  const snapshot = resolveToolState(
    state,
    paneKey,
    extractToolFields('zen', eventName, hookPayload),
    { resetOnNewTurn }
  )
  // A failed tool's own stderr is evidence, not prose the assistant wrote.
  const errorText =
    eventName === 'PostToolUseFailure' ? readString(hookPayload, 'error') : undefined

  return normalizeAgentStatusPayload({
    state: stateName,
    prompt: resolvePrompt(state, paneKey, promptText, { resetOnNewTurn }),
    agentType: 'zen',
    toolName: snapshot.toolName,
    toolInput: snapshot.toolInput,
    interactivePrompt: snapshot.interactivePrompt,
    lastAssistantMessage: errorText ?? snapshot.lastAssistantMessage,
    lastAssistantMessageIsToolOutput:
      errorText !== undefined ? true : snapshot.lastAssistantMessageIsToolOutput
  })
}
