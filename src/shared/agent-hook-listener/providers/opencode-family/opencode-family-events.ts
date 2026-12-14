import { continueMainAgentStatus } from '../../../agent-status/lifecycle/agent-lead-status-fold'
import {
  normalizeAgentStatusPayload,
  type ParsedAgentStatusPayload
} from '../../../agent-status/contracts/agent-status-types'
import type {
  AgentMainAgentStatus,
  AgentTurnFailure
} from '../../../agent-status/lifecycle/main-agent-status'
import type { HookListenerState } from '../../listener-state'
import { resolvePrompt, resolveToolState } from '../../prompt-fields'
import { extractToolFields, isNewTurnEvent } from '../../provider-event-routing'

export function normalizeOpenCodeFamilyEvent(
  source: 'opencode' | 'opencode2' | 'mimo-code',
  state: HookListenerState,
  eventName: unknown,
  promptText: string,
  paneKey: string,
  hookPayload: Record<string, unknown>,
  previousMainAgent?: AgentMainAgentStatus
): ParsedAgentStatusPayload | null {
  const resetsTurn =
    isNewTurnEvent(source, eventName) ||
    (eventName === 'MessagePart' && hookPayload.role === 'user')
  const stateName =
    eventName === 'SessionBusy' || eventName === 'MessagePart'
      ? 'working'
      : eventName === 'SessionIdle'
        ? 'done'
        : (source === 'opencode' || source === 'opencode2') && eventName === 'SessionStart'
          ? 'done'
          : eventName === 'PermissionRequest' || eventName === 'AskUserQuestion'
            ? 'waiting'
            : null

  if (!stateName) {
    return null
  }

  const snapshot = resolveToolState(
    state,
    paneKey,
    extractToolFields(source, eventName, hookPayload),
    {
      resetOnNewTurn: resetsTurn
    }
  )

  const rootState = hookPayload.root_state
  const errorName =
    typeof hookPayload.root_turn_error_name === 'string' ? hookPayload.root_turn_error_name : ''
  const failedTurn = rootState === 'done' && errorName !== ''
  const mainAgent =
    (source === 'opencode' || source === 'opencode2') &&
    (rootState === 'working' || rootState === 'waiting' || rootState === 'done')
      ? continueMainAgentStatus(
          eventName === 'SessionStart'
            ? undefined
            : (previousMainAgent ?? state.lastStatusByPaneKey.get(paneKey)?.payload.mainAgent),
          {
            state: rootState,
            outcome: failedTurn
              ? errorName === 'MessageAbortedError'
                ? 'cancellation'
                : 'failure'
              : undefined,
            ...(failedTurn && errorName !== 'MessageAbortedError'
              ? { failure: openCodeTurnFailure(errorName, hookPayload) }
              : {})
          },
          Date.now()
        )
      : undefined

  return normalizeAgentStatusPayload({
    state: stateName,
    prompt: resolvePrompt(state, paneKey, promptText, {
      resetOnNewTurn: resetsTurn
    }),
    agentType: source,
    toolName: snapshot.toolName,
    toolInput: snapshot.toolInput,
    interactivePrompt: snapshot.interactivePrompt,
    lastAssistantMessage: snapshot.lastAssistantMessage,
    lastAssistantMessageIsToolOutput: snapshot.lastAssistantMessageIsToolOutput,
    sessionBoundary:
      (source === 'opencode' || source === 'opencode2') && eventName === 'SessionStart'
        ? true
        : undefined,
    // The failed turn's `<integration>/<model>`, so a switch only picks profiles with that login.
    ...(failedTurn && typeof hookPayload.root_model === 'string' && hookPayload.root_model
      ? { model: hookPayload.root_model }
      : {}),
    ...(mainAgent ? { mainAgent } : {}),
    ...(stateName === 'done' && mainAgent?.outcome === 'cancellation' ? { interrupted: true } : {})
  })
}

/** OpenCode's typed error (`provider.rate-limit`) as the row's snake_case code, with its reset. */
function openCodeTurnFailure(
  errorName: string,
  hookPayload: Record<string, unknown>
): AgentTurnFailure {
  const code = errorName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^[^a-z]+|_+$/g, '')
    .slice(0, 64)
  const resetsAt = hookPayload.root_turn_error_resets_at
  return {
    // A 402 is a billing refusal with no reset, as the chat reads it.
    error:
      hookPayload.root_turn_error_status === 402 ? 'provider_payment_required' : code || 'unknown',
    ...(typeof resetsAt === 'number' && Number.isFinite(resetsAt) && resetsAt > 0
      ? { resetsAt }
      : {})
  }
}
