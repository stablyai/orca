import {
  normalizeAgentStatusPayload,
  type ParsedAgentStatusPayload
} from '../../../agent-status/contracts/agent-status-types'
import type { ToolSnapshot } from '../../listener-event'
import { clearPaneTurnCacheState, type HookListenerState } from '../../listener-state'
import { resolvePrompt, resolveToolState } from '../../prompt-fields'
import { readString } from '../../tool-input-preview'

export function extractLumoToolFields(
  eventName: unknown,
  hookPayload: Record<string, unknown>
): ToolSnapshot {
  return eventName === 'turn_end'
    ? { lastAssistantMessage: readString(hookPayload, 'last_message') }
    : {}
}

export function normalizeLumoEvent(
  state: HookListenerState,
  eventName: unknown,
  promptText: string,
  paneKey: string,
  hookPayload: Record<string, unknown>
): ParsedAgentStatusPayload | null {
  if (eventName === 'session_start') {
    clearPaneTurnCacheState(state, paneKey)
    return null
  }
  if (eventName !== 'user_prompt' && eventName !== 'turn_end' && eventName !== 'session_end') {
    return null
  }
  const resetOnNewTurn = eventName === 'user_prompt'
  const snapshot = resolveToolState(state, paneKey, extractLumoToolFields(eventName, hookPayload), {
    resetOnNewTurn
  })
  const prompt = resolvePrompt(state, paneKey, promptText, { resetOnNewTurn })
  if (eventName === 'session_end') {
    clearPaneTurnCacheState(state, paneKey)
  }
  return normalizeAgentStatusPayload({
    agentType: 'lumo',
    state: resetOnNewTurn ? 'working' : 'done',
    prompt,
    lastAssistantMessage: snapshot.lastAssistantMessage
  })
}
