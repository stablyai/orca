import {
  normalizeAgentStatusPayload,
  type ParsedAgentStatusPayload
} from '../../../agent-status/contracts/agent-status-types'
import { isPlainRecord } from '../../../validation/plain-record'
import { clearActiveToolFieldsUpdate, extractToolResponseText } from '../../interactive-tool'
import type { ToolSnapshot } from '../../listener-event'
import type { HookListenerState } from '../../listener-state'
import { resolvePrompt, resolveToolState } from '../../prompt-fields'
import {
  deriveFallbackToolInputPreview,
  deriveToolInputPreview,
  hasOwnField,
  readString,
  toolUpdate
} from '../../tool-input-preview'

export function extractPolytokenToolFields(
  event: unknown,
  body: Record<string, unknown>
): ToolSnapshot {
  if (event === 'post_tool_use_failure') {
    const error =
      (isPlainRecord(body.failure) ? readString(body.failure, 'error_message') : undefined) ??
      extractToolResponseText(body.error) ??
      readString(body, 'error') ??
      readString(body, 'message')
    return {
      ...clearActiveToolFieldsUpdate(),
      ...(error ? { lastAssistantMessage: error, lastAssistantMessageIsToolOutput: true } : {})
    }
  }
  if (event !== 'pre_tool_use' && event !== 'post_tool_use') {
    return {}
  }
  const toolName = readString(body, 'tool_name')
  const toolInput =
    deriveToolInputPreview(toolName, body.input) ?? deriveFallbackToolInputPreview(body.input)
  return toolUpdate({ toolName, toolInput }, { hasToolInputField: hasOwnField(body, 'input') })
}

export function normalizePolytokenEvent(
  state: HookListenerState,
  event: unknown,
  prompt: string,
  paneKey: string,
  body: Record<string, unknown>
): ParsedAgentStatusPayload | null {
  let status: 'working' | 'waiting' | 'done'
  switch (event) {
    case 'pre_user_prompt':
    case 'pre_model_turn':
      status = 'working'
      break
    case 'post_tool_use':
    case 'post_tool_use_failure': {
      // Post-tool hooks run asynchronously and may arrive after stop or the next prompt.
      const previous = state.lastStatusByPaneKey.get(paneKey)
      const promptId = readString(body, 'prompt_id')
      const hostKey = previous?.hostTurn?.currentTurnKey
      const activePromptId =
        previous?.nativeTurnKey ?? (hostKey?.startsWith('turn:') ? hostKey.slice(5) : undefined)
      const activeCall = previous?.hookEventName === 'pre_tool_use' ? previous.toolUseId : undefined
      const session = previous?.providerSession?.id
      const callId = readString(body, 'call_id')
      const sameSession = session && session === readString(body, 'session_id')
      const sameCall = activeCall && activeCall === callId && sameSession
      if (previous?.payload.agentType === 'polytoken') {
        if (
          previous.providerSessionOnly ||
          previous.payload.state === 'done' ||
          (session && !sameSession) ||
          (promptId && activePromptId ? promptId !== activePromptId : !sameCall)
        ) {
          return null
        }
        if (activeCall && !sameCall) {
          // Carry a sibling failure to the next status without replacing the live question or its ID.
          if (
            event === 'post_tool_use_failure' &&
            callId &&
            sameSession &&
            promptId &&
            promptId === activePromptId
          ) {
            const { lastAssistantMessage } = extractPolytokenToolFields(event, body)
            if (lastAssistantMessage) {
              resolveToolState(
                state,
                paneKey,
                { lastAssistantMessage, lastAssistantMessageIsToolOutput: true },
                { resetOnNewTurn: false }
              )
            }
          }
          return null
        }
      }
      status = 'working'
      break
    }
    case 'pre_tool_use':
      status = body.tool_name === 'ask_user_question' ? 'waiting' : 'working'
      break
    case 'stop':
      status = 'done'
      break
    default:
      return null
  }
  const reset = { resetOnNewTurn: event === 'pre_user_prompt' }
  const snapshot = resolveToolState(state, paneKey, extractPolytokenToolFields(event, body), reset)
  return normalizeAgentStatusPayload({
    ...snapshot,
    agentType: 'polytoken',
    state: status,
    prompt: resolvePrompt(state, paneKey, prompt, reset),
    model: readString(body, 'model_name')
  })
}
