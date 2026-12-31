import type { ParsedAgentStatusPayload } from '../../../agent-status/contracts/agent-status-types'
import { mainAgentTurnInterrupted } from '../../../agent-status/lifecycle/agent-lead-status-fold'
import type { AgentHookEventPayload } from '../../listener-event'
import type { HookListenerState } from '../../listener-state'
import { codexMainAgentStatusForPayload, setCodexMainAgentTurnState } from './codex-state'

/** The saved turn lost its process: it was open when Orca relaunched it, or an earlier report said so. */
export function isCutCodexTurn(previous: AgentHookEventPayload): boolean {
  return (
    (previous.relaunched === true && previous.payload.state !== 'done') ||
    // A resume-only row was dismissed or retired, so its verdict must not come back.
    (previous.providerSessionOnly !== true &&
      previous.payload.sessionBoundary === true &&
      previous.payload.mainAgent?.outcome === 'interruption')
  )
}

/** Stays a session boundary, so readiness waits and reboot recovery still see an idle new process. */
export function withCutCodexTurn(
  state: HookListenerState,
  event: AgentHookEventPayload,
  cut: ParsedAgentStatusPayload
): AgentHookEventPayload {
  // Only children may have been running after the main agent's own turn ended.
  const ended = cut.mainAgent?.state === 'done' ? cut.mainAgent : undefined
  const lead = setCodexMainAgentTurnState(state, event.paneKey, {
    state: 'done',
    outcome: ended ? ended.outcome : 'interruption',
    failure: ended?.failure,
    stateStartedAt: ended?.stateStartedAt,
    sessionId: event.providerSession?.id,
    model: event.payload.model
  })
  return {
    ...event,
    payload: {
      ...event.payload,
      prompt: cut.prompt,
      lastAssistantMessage: cut.lastAssistantMessage,
      lastAssistantMessageIsToolOutput: cut.lastAssistantMessageIsToolOutput,
      interrupted: mainAgentTurnInterrupted(lead) || undefined,
      mainAgent: codexMainAgentStatusForPayload(lead)
    }
  }
}
