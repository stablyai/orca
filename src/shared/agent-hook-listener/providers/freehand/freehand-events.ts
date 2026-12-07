import {
  normalizeAgentStatusPayload,
  type AgentStatusState,
  type ParsedAgentStatusPayload
} from '../../../agent-status/contracts/agent-status-types'
import { clearPaneTurnCacheState, type HookListenerState } from '../../listener-state'
import type { ToolSnapshot } from '../../listener-event'
import { resolvePrompt, resolveToolState } from '../../prompt-fields'
import { deriveToolInputPreview, readString, toolUpdate } from '../../tool-input-preview'

const FREEHAND_EVENT_STATES: Record<string, AgentStatusState> = {
  pre_bash: 'working',
  post_bash: 'working',
  post_turn: 'done'
}

const turnKeyByListenerState = new WeakMap<HookListenerState, Map<string, string>>()

function freehandTurnKeys(state: HookListenerState): Map<string, string> {
  let keys = turnKeyByListenerState.get(state)
  if (!keys) {
    keys = new Map<string, string>()
    turnKeyByListenerState.set(state, keys)
  }
  return keys
}

export function extractFreehandToolFields(
  eventName: unknown,
  hookPayload: Record<string, unknown>
): ToolSnapshot {
  if (eventName === 'pre_bash') {
    const command = readString(hookPayload, 'command')
    return toolUpdate(
      {
        toolName: 'bash',
        toolInput: command ? deriveToolInputPreview('bash', { command }) : undefined
      },
      { hasToolInputField: command !== undefined }
    )
  }
  if (eventName === 'post_bash') {
    return toolUpdate({ toolName: 'bash', toolInput: undefined }, { hasToolInputField: false })
  }
  return {}
}

export function normalizeFreehandEvent(
  state: HookListenerState,
  eventName: unknown,
  promptText: string,
  paneKey: string,
  hookPayload: Record<string, unknown>,
  sessionContext?: {
    prompt?: { interactionKey?: string } | null
    model?: string
    lastAssistantMessage?: string
  }
): ParsedAgentStatusPayload | null {
  if (eventName === 'on_session_start') {
    // Idle session start binds session_id without asserting a running turn.
    freehandTurnKeys(state).delete(paneKey)
    clearPaneTurnCacheState(state, paneKey)
    return null
  }

  const stateName = FREEHAND_EVENT_STATES[String(eventName)]
  if (!stateName) {
    return null
  }

  const turnKeys = freehandTurnKeys(state)
  const turnKey = sessionContext?.prompt?.interactionKey
  const previousTurnKey = paneKey ? turnKeys.get(paneKey) : undefined
  const resetOnNewTurn = Boolean(
    paneKey && turnKey && previousTurnKey !== undefined && previousTurnKey !== turnKey
  )
  if (paneKey && turnKey) {
    turnKeys.set(paneKey, turnKey)
  }

  const snapshot = resolveToolState(
    state,
    paneKey,
    extractFreehandToolFields(eventName, hookPayload),
    { resetOnNewTurn }
  )

  const turnStatus = eventName === 'post_turn' ? readString(hookPayload, 'status') : undefined
  const statusFailureNote =
    turnStatus && turnStatus !== 'replied' && turnStatus !== 'done'
      ? `Turn ended with status: ${turnStatus}`
      : undefined

  return normalizeAgentStatusPayload({
    state: stateName,
    prompt: resolvePrompt(state, paneKey, promptText, { resetOnNewTurn }),
    agentType: 'freehand',
    model: sessionContext?.model ?? readString(hookPayload, 'model'),
    toolName: snapshot.toolName,
    toolInput: snapshot.toolInput,
    interactivePrompt: snapshot.interactivePrompt,
    lastAssistantMessage:
      statusFailureNote ?? sessionContext?.lastAssistantMessage ?? snapshot.lastAssistantMessage,
    lastAssistantMessageIsToolOutput: snapshot.lastAssistantMessageIsToolOutput
  })
}
