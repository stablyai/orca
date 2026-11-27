// One chat's continuation inside a restart action: it holds its start slot until handover or a start
// failure, and reports the provider's verdict apart from the slot.

import {
  AgentSessionRefusalError,
  agentSessionRefusalFromReference
} from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentSessionResumeMarker } from '../../../../shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import {
  startStructuredAgentSessionContinuation,
  type StructuredAgentSessionContinuationDeps,
  type StructuredAgentSessionContinuationOutcome
} from './structured-agent-session-restart-continuation'

/** An automatic continuation's own agent start gives its slot back sooner than an ordinary start,
 *  so one hung start cannot hold a slot the others need; the next launch retries it. A person's
 *  Resume, and any other send's start, keep the ordinary ceiling. */
export const RESTART_CONTINUATION_START_CEILING_MS = 3 * 60_000

export type RestartContinueOne = (
  marker: AgentSessionResumeMarker,
  continuationId: string
) => Promise<void>

export function restartContinueOne(input: {
  deps: (marker: AgentSessionResumeMarker) => StructuredAgentSessionContinuationDeps
  /** Set for automatic actions: caps the start this continuation's own send causes. */
  capStartCeiling?: (sessionId: string, startedFor: string, ceilingMs: number) => () => void
  settled: (outcome: StructuredAgentSessionContinuationOutcome) => void
  /** Provider answers still awaited once the slot is released. */
  verdicts: Promise<void>[]
}): RestartContinueOne {
  return async (marker, continuationId) => {
    const release = input.capStartCeiling?.(
      marker.sessionId,
      continuationId,
      RESTART_CONTINUATION_START_CEILING_MS
    )
    const started = await startStructuredAgentSessionContinuation(
      input.deps(marker),
      marker.sessionId,
      marker,
      continuationId
    ).finally(() => release?.())
    if ('done' in started) {
      input.settled(started.done)
      const { outcome, reason, refusal } = started.done
      if (outcome === 'refused') {
        // Preserve refusal details beside the filed code.
        throw refusal
          ? new AgentSessionRefusalError(agentSessionRefusalFromReference(refusal, refusal.code))
          : new Error(reason ?? 'agent_session_continuation_refused')
      }
      return
    }
    input.verdicts.push(started.verdict().then(input.settled))
  }
}
