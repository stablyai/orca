import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import type { AgentProviderSessionMetadata } from '#shared/agent-session/lifecycle/agent-session-resume'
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
  if (
    !previousSession ||
    !reportsAResume(previous, incoming, origin) ||
    !restatesAcceptedTurn(previous, previousSession, incoming)
  ) {
    return null
  }
  const {
    agentPresence: _sleptOwner,
    restoredUnconfirmed: _restored,
    paneSleep: _sleep,
    executionHost: previousHost,
    ...accepted
  } = previous
  const providerSession =
    incoming.providerSession &&
    resumedSession(previousSession, incoming.providerSession, incoming.payload.agentType)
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

function reportsAResume(
  previous: EnrichedAgentHookEventPayload,
  incoming: AgentHookEventPayload,
  origin: AgentStatusObservationOrigin
): boolean {
  const { agentType, sessionBoundary } = incoming.payload
  return (
    (agentType === 'claude' ||
      // A live Codex or Antigravity resume restates its session the same way.
      agentType === 'codex' ||
      agentType === 'antigravity' ||
      previous.observation?.origin === 'launch' ||
      // Replayed starts (local spool or remote envelope) must not replace a saved completion.
      incoming.isReplay === true) &&
    (sessionBoundary === true || (origin === 'osc' && previous.observation?.origin === 'launch'))
  )
}

function restatesAcceptedTurn(
  previous: EnrichedAgentHookEventPayload,
  previousSession: AgentProviderSessionMetadata,
  incoming: AgentHookEventPayload
): boolean {
  return (
    // Terminal work after a resume is shown as it is on main; only restated verdicts continue.
    incoming.payload.state === 'done' &&
    incoming.toolAgentId === undefined &&
    !endsAnotherTurn(previous, incoming) &&
    previous.payload.state === 'done' &&
    previous.payload.sessionBoundary !== true &&
    previous.providerSessionOnly !== true &&
    previous.payload.agentType === incoming.payload.agentType &&
    sameAgentStatusTerminalOwner(previous, incoming) &&
    agentProviderSessionsEqual(
      incoming.payload.agentType,
      previousSession,
      incoming.providerSession
    )
  )
}

/** The resumed binding, with what the earlier one knew and this report leaves out. */
function resumedSession(
  previous: AgentProviderSessionMetadata,
  incoming: AgentProviderSessionMetadata,
  agentType: string | undefined
): AgentProviderSessionMetadata {
  return {
    ...incoming,
    ...(incoming.transcriptPath === undefined && previous.transcriptPath !== undefined
      ? { transcriptPath: previous.transcriptPath }
      : {}),
    // A resumed Claude runs its command's model, which already names an earlier switch.
    ...(agentType !== 'claude' && incoming.model === undefined && previous.model !== undefined
      ? { model: previous.model }
      : {})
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
