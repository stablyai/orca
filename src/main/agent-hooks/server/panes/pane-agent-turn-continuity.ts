import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import { agentProviderSessionsEqual } from '#shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import type { AgentStatusObservationOrigin } from '#shared/agent-status/contracts/agent-status-observation'
import { sameAgentStatusTerminalOwner } from '#shared/agent-status/identity/agent-status-terminal-owner'
import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'

/** Resume startup reports keep the conversation's accepted verdict until a new turn. */
export function resumedAcceptedTurn(
  previous: EnrichedAgentHookEventPayload,
  incoming: AgentHookEventPayload,
  origin: AgentStatusObservationOrigin
): EnrichedAgentHookEventPayload | null {
  const previousSession = previous.providerSession
  const continuesTurn =
    (incoming.payload.agentType === 'claude' ||
      // A live Codex or Antigravity resume restates its session the same way.
      incoming.payload.agentType === 'codex' ||
      incoming.payload.agentType === 'antigravity' ||
      previous.observation?.origin === 'launch' ||
      // Replayed starts (local spool or remote envelope) must not replace a saved completion.
      incoming.isReplay === true) &&
    (incoming.payload.sessionBoundary === true ||
      (origin === 'osc' && previous.observation?.origin === 'launch')) &&
    // Terminal work after a resume is shown as it is on main; only restated verdicts continue.
    incoming.payload.state === 'done' &&
    incoming.toolAgentId === undefined &&
    !endsAnotherTurn(previous, incoming) &&
    previous.payload.state === 'done' &&
    previous.payload.sessionBoundary !== true &&
    previous.providerSessionOnly !== true &&
    previousSession !== undefined &&
    previous.payload.agentType === incoming.payload.agentType &&
    sameAgentStatusTerminalOwner(previous, incoming) &&
    agentProviderSessionsEqual(
      incoming.payload.agentType,
      previousSession,
      incoming.providerSession
    )
  if (!continuesTurn || !previousSession) {
    return null
  }
  const {
    agentPresence: _sleptOwner,
    restoredUnconfirmed: _restored,
    paneSleep: _sleep,
    executionHost: previousHost,
    ...accepted
  } = previous
  const providerSession = incoming.providerSession
    ? {
        ...incoming.providerSession,
        ...(incoming.providerSession.transcriptPath === undefined &&
        previousSession.transcriptPath !== undefined
          ? { transcriptPath: previousSession.transcriptPath }
          : {}),
        // A resumed Claude runs its command's model, which already names an earlier switch.
        ...(incoming.payload.agentType !== 'claude' &&
        incoming.providerSession.model === undefined &&
        previousSession.model !== undefined
          ? { model: previousSession.model }
          : {})
      }
    : undefined
  // The host follows the binding: a resuming hook's own binding brings its own host.
  const executionHost =
    incoming.executionHost ??
    (!incoming.providerSession || incoming.providerSession === previousSession
      ? previousHost
      : undefined)
  return {
    ...accepted,
    connectionId: incoming.connectionId,
    ...(providerSession ? { providerSession } : {}),
    ...(incoming.agentPresence ? { agentPresence: incoming.agentPresence } : {}),
    ...(incoming.terminalHandle ? { terminalHandle: incoming.terminalHandle } : {}),
    ...(executionHost ? { executionHost } : {})
  }
}

/** A completion stamped with its own turn end is a later turn, not a restatement. */
function endsAnotherTurn(
  previous: EnrichedAgentHookEventPayload,
  incoming: AgentHookEventPayload
): boolean {
  return (
    (incoming.turnEndedAt !== undefined && incoming.turnEndedAt !== previous.turnEndedAt) ||
    (incoming.payload.turnCompletedAt !== undefined &&
      incoming.payload.turnCompletedAt !== previous.payload.turnCompletedAt)
  )
}

export function resolvedHookAgentType<T extends AgentHookEventPayload>(
  row: T,
  agentType: AgentHookEventPayload['payload']['agentType']
): T {
  return row.payload.agentType === agentType
    ? row
    : { ...row, payload: { ...row.payload, agentType } }
}
