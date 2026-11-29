import type { SubmissionRejectionFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import type { AgentSessionOrcaRetirement } from '../../../../shared/agent-session/lifecycle/leases/agent-session-death-evidence'
import type { StructuredAgentSessionEndedEvent } from '../providers/structured-agent-session-adapter'

export type StructuredAgentSessionChildExit = {
  deathEvidenceKind?: 'kill-delivered'
  heldSends?: ReadonlySet<string>
  expected: boolean
  /** Log only; failure supplies user-facing wording. */
  reason: string
  failure?: SubmissionRejectionFact
  observedAt?: number
  startupUnanswered?: true
  /** Orca stopped the agent after its own failure; the exit stays unexpected for the turn. */
  closedByOrca?: true
  endedBeforeAcquire?: true
  /** An expected close Orca requested to retire a resting agent. */
  orcaRetired?: AgentSessionOrcaRetirement
}

export function structuredAgentSessionEndedEventExit(
  event: StructuredAgentSessionEndedEvent
): StructuredAgentSessionChildExit {
  return {
    expected: event.cause === 'requested-close',
    ...(event.deathEvidenceKind ? { deathEvidenceKind: event.deathEvidenceKind } : {}),
    reason: event.reason,
    ...(event.failure ? { failure: event.failure } : {}),
    ...(event.observedAt === undefined ? {} : { observedAt: event.observedAt }),
    ...(event.startupUnanswered ? { startupUnanswered: event.startupUnanswered } : {}),
    ...(event.closedByOrca ? { closedByOrca: true as const } : {}),
    ...(event.endedBeforeAcquire ? { endedBeforeAcquire: true as const } : {})
  }
}
