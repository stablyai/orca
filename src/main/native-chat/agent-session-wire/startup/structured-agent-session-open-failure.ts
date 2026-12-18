import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import type {
  StructuredAgentSessionHostSession,
  StructuredAgentSessionProviderChildIdentity
} from '../host/structured-agent-session-host-types'
import { providerChildExitProven } from '../host/structured-agent-session-provider-child'
import { refusedStructuredAgentSessionStart } from './structured-agent-session-start-eligibility'
import { failedStructuredAgentSessionStart } from './structured-agent-session-start-failure-row'
import type {
  AgentSessionStartFailure,
  AgentSessionStartRetryBackoff
} from './structured-agent-session-start-failure'
import type { StructuredAgentSessionResumeOutcome } from './structured-agent-session-agent-start'
import {
  isStructuredAgentSessionStartupContractBreach,
  isStructuredAgentSessionStartupExpired
} from './structured-agent-session-startup-attempt-contract'

/** A safe verdict replays only once this child's exit is proven; no verdict replays nothing. */
export function structuredAgentSessionOpenFailure(
  session: Pick<StructuredAgentSessionHostSession, 'child' | 'lastEndedChild'> | undefined,
  {
    child,
    failure
  }: {
    child: StructuredAgentSessionProviderChildIdentity | null
    failure?: AgentSessionStartFailure
  }
): StructuredAgentSessionResumeOutcome {
  const exitProven = providerChildExitProven(session, child)
  // A verdict replayed at most once needs no exit proof to end as its own answer.
  if (
    !child ||
    !failure ||
    (failure.retry === 'safe' && !exitProven && failure.replayOnce === undefined)
  ) {
    return refusedStructuredAgentSessionStart(
      'agent_session_ownership_unknown',
      { reason: 'ownerUnproven' },
      'The previous agent process could not be verified as stopped.'
    )
  }
  const retry = failure.retry === 'safe' && exitProven
  const retryBackoff: AgentSessionStartRetryBackoff | undefined = retry
    ? failure.retryBackoff
    : undefined
  return {
    ...failedStructuredAgentSessionStart(),
    startKey: child.generation,
    failure: failure.fact,
    ...(failure.replayOnce === undefined ? {} : { replayOnce: failure.replayOnce }),
    ...(retryBackoff === undefined ? {} : { retryBackoff }),
    retry
  }
}

/** The deadline keeps its own outcome; a broken adapter contract fails the start; anything else
 *  stopping it is cancellation. */
export function stoppedStructuredAgentSessionStart(
  reason: unknown
): Extract<StructuredAgentSessionResumeOutcome, { ok: false }> {
  const base = failedStructuredAgentSessionStart()
  return isStructuredAgentSessionStartupExpired(reason)
    ? { ...base, expired: true }
    : isStructuredAgentSessionStartupContractBreach(reason)
      ? { ...base, failure: agentSessionFailureFact('providerStartFailed') }
      : { ...base, aborted: true }
}
