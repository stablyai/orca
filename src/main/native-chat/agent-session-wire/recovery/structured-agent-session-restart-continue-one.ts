// One chat's continuation inside a restart action: it holds its start slot until handover or a start
// failure, and reports the provider's verdict apart from the slot.

import {
  AgentSessionRefusalError,
  agentSessionRefusalFromReference
} from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentSessionResumeMarker } from '../../../../shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import {
  continuationDeps,
  startStructuredAgentSessionContinuation,
  type StructuredAgentSessionContinuationHost,
  type StructuredAgentSessionContinuationDeps,
  type StructuredAgentSessionContinuationOutcome
} from './structured-agent-session-restart-continuation'

/** An automatic continuation's own agent start gives its slot back sooner than an ordinary start,
 *  so one hung start cannot hold a slot the others need; the next launch retries it. A person's
 *  Resume, and any other send's start, keep the ordinary ceiling. */
export const RESTART_CONTINUATION_START_CEILING_MS = 3 * 60_000

export type RestartContinueOne = (
  marker: AgentSessionResumeMarker,
  continuationId: string,
  operationId: string
) => Promise<void>

export function restartContinueOne(input: {
  deps: (marker: AgentSessionResumeMarker) => StructuredAgentSessionContinuationDeps
  /** Set for automatic actions: caps the start this continuation's own send causes. */
  capStartCeiling?: (sessionId: string, startedFor: string, ceilingMs: number) => () => void
  /** Each chat's outcome as soon as it is known. */
  settled: (
    outcome: StructuredAgentSessionContinuationOutcome,
    action: { operationId: string; marker: AgentSessionResumeMarker }
  ) => Promise<void>
  /** Provider answers still awaited once the slot is released. */
  verdicts: Promise<void>[]
}): RestartContinueOne {
  return async (marker, continuationId, operationId) => {
    const settled = (outcome: StructuredAgentSessionContinuationOutcome) =>
      input.settled(outcome, { operationId, marker })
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
      await settled(started.done)
      const { outcome, reason, refusal } = started.done
      if (outcome === 'refused') {
        // Preserve refusal details beside the filed code.
        throw refusal
          ? new AgentSessionRefusalError(agentSessionRefusalFromReference(refusal, refusal.code))
          : new Error(reason ?? 'agent_session_continuation_refused')
      }
      return
    }
    input.verdicts.push(started.verdict().then(settled))
  }
}

/** A restart action's continuation of one chat. An automatic one counts its take at the send's last
 *  cancellable point (once the send goes ahead, not when reserved) and caps its own agent start. */
export function restartActionContinueOne(input: {
  host: StructuredAgentSessionContinuationHost
  automatic:
    | {
        custody: { take: (marker: AgentSessionResumeMarker) => Promise<void> }
        capStartCeiling:
          | ((sessionId: string, startedFor: string, ms: number) => () => void)
          | undefined
      }
    | undefined
  settled: Parameters<typeof restartContinueOne>[0]['settled']
  verdicts: Promise<void>[]
}): RestartContinueOne {
  const { host, automatic } = input
  return restartContinueOne({
    deps: (marker) =>
      continuationDeps(host, async () => {
        const wanted = await host.stillResumable(marker)
        if (wanted && automatic) {
          await automatic.custody.take(marker)
        }
        return wanted
      }),
    ...(automatic?.capStartCeiling ? { capStartCeiling: automatic.capStartCeiling } : {}),
    settled: input.settled,
    verdicts: input.verdicts
  })
}
