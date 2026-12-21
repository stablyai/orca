import {
  normalizeAgentStatusPayload,
  type AgentStatusState,
  type ParsedAgentStatusPayload
} from '../../../agent-status/contracts/agent-status-types'
import {
  agentVerdictFields,
  type AgentVerdictFields
} from '../../../agent-status/lifecycle/agent-main-agent-verdict'
import { failedMainAgentStatus } from '../../../agent-status/lifecycle/main-agent-status'
import {
  clearPaneStatusCacheState,
  clearPaneTurnCacheState,
  type HookListenerState
} from '../../listener-state'
import { resolvePrompt, resolveToolState } from '../../prompt-fields'
import { extractToolFields, isNewTurnEvent } from '../../provider-event-routing'
import { readString } from '../../tool-input-preview'

// Lifecycle mapping follows coda's documented hook events; idle SessionStart takes the early path.
const CODA_EVENT_STATES: Record<string, AgentStatusState> = {
  UserPromptSubmit: 'working',
  PreToolUse: 'working',
  PostToolUse: 'working',
  Stop: 'done',
  SessionEnd: 'done'
}

export function normalizeCodaEvent(
  state: HookListenerState,
  eventName: unknown,
  promptText: string,
  paneKey: string,
  hookPayload: Record<string, unknown>
): ParsedAgentStatusPayload | null {
  if (eventName === 'SessionStart') {
    // Idle open/attach/resume must not assert working before input, and a fresh
    // session must not inherit the previous session's failed-turn verdict.
    clearPaneTurnCacheState(state, paneKey)
    clearPaneStatusCacheState(state, paneKey)
    return null
  }

  const stateName = CODA_EVENT_STATES[String(eventName)]
  if (!stateName) {
    return null
  }

  // The POSIX script backgrounds PreToolUse, so a delayed request can arrive
  // after the same turn's Stop and would replace done with working. Track the
  // newest turn per pane and drop detached tool events from closed turns. A
  // turn we never observed (listener restart) stays open: the surviving Coda
  // process keeps sending tool events and Stop still closes the turn.
  const sessionId = readString(hookPayload, 'session_id')
  if (eventName === 'UserPromptSubmit') {
    state.codaActiveTurnByPaneKey.set(paneKey, sessionId ? { sessionId } : {})
  } else if (eventName === 'Stop' || eventName === 'SessionEnd') {
    const observed = state.codaActiveTurnByPaneKey.get(paneKey)
    state.codaActiveTurnByPaneKey.set(paneKey, { ...observed, closed: true })
  } else {
    const turn = state.codaActiveTurnByPaneKey.get(paneKey)
    if (turn?.closed) {
      return null
    }
  }

  // Why: a failed turn's verdict must survive the later SessionEnd, which carries no error status.
  const previousCodaDone = state.lastStatusByPaneKey.get(paneKey)?.payload
  const inheritedVerdict: AgentVerdictFields =
    eventName === 'SessionEnd' &&
    previousCodaDone?.state === 'done' &&
    previousCodaDone.agentType === 'coda'
      ? agentVerdictFields(previousCodaDone)
      : {}

  const resetOnNewTurn = isNewTurnEvent('coda', eventName)
  // Why the error text first: a failed turn's own message beats the reply it never replaced.
  const errorText = hookPayload.status === 'error' ? readString(hookPayload, 'error') : undefined
  // Mark tool errors so stderr does not render as assistant prose in native chat.
  const errorIsToolOutput = errorText !== undefined && eventName === 'PostToolUse'
  const snapshot = resolveToolState(
    state,
    paneKey,
    {
      ...extractToolFields('coda', eventName, hookPayload),
      // The failed turn's error replaces the cached reply so a later SessionEnd cannot restore it.
      ...(errorText !== undefined
        ? { lastAssistantMessage: errorText, lastAssistantMessageIsToolOutput: errorIsToolOutput }
        : {})
    },
    { resetOnNewTurn }
  )

  return normalizeAgentStatusPayload({
    state: stateName,
    prompt: resolvePrompt(state, paneKey, promptText, { resetOnNewTurn }),
    agentType: 'coda',
    // Keep live model stamps after in-session /model switches.
    model: readString(hookPayload, 'model'),
    // Why: a failed turn's verdict must survive the later SessionEnd.
    mainAgent:
      eventName === 'Stop' && hookPayload.status === 'error'
        ? failedMainAgentStatus()
        : inheritedVerdict.mainAgent,
    ...snapshot,
    ...(errorText !== undefined
      ? { lastAssistantMessage: errorText, lastAssistantMessageIsToolOutput: errorIsToolOutput }
      : {})
  })
}
