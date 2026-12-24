import type { ParsedAgentStatusPayload } from '../../../agent-status/contracts/agent-status-types'
import { mainAgentTurnInterrupted } from '../../../agent-status/lifecycle/agent-lead-status-fold'
import type { AgentHookEventPayload } from '../../listener-event'
import type { HookListenerState } from '../../listener-state'
import { codexMainAgentStatusForPayload, setCodexMainAgentTurnState } from './codex-state'

/** The saved turn lost its process: it was still open after a restart, or an earlier resume said so. */
export function isCutCodexTurn(previous: AgentHookEventPayload): boolean {
  return (
    (previous.restoredUnconfirmed === true && previous.payload.state !== 'done') ||
    (previous.payload.sessionBoundary === true &&
      previous.payload.mainAgent?.outcome === 'interruption')
  )
}

/** Stays a session boundary, so readiness waits and reboot recovery still see an idle new process. */
export function withCutCodexTurn(
  state: HookListenerState,
  event: AgentHookEventPayload,
  cut: ParsedAgentStatusPayload
): AgentHookEventPayload {
  const lead = setCodexMainAgentTurnState(state, event.paneKey, {
    state: 'done',
    // Only children may have been running after the main agent's own turn ended.
    outcome: cut.mainAgent?.state === 'done' ? cut.mainAgent.outcome : 'interruption',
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
