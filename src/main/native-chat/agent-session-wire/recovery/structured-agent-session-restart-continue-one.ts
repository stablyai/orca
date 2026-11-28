// One chat's continuation inside a restart action: it holds its start slot until handover or a start
// failure, and reports the provider's verdict apart from the slot.

import {
  AgentSessionRefusalError,
  agentSessionRefusalFromReference
} from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentSessionResumeMarker } from '../../../../shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import { verdictOf } from './structured-agent-session-continuation-verdict'
import {
  isAbortSignalReason,
  waitForPromiseWithSignal
} from '../../../../shared/concurrency/abort-signal-reason'
import {
  continuationDeps,
  noteOutcome,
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
  deps: (
    marker: AgentSessionResumeMarker,
    signal?: AbortSignal
  ) => StructuredAgentSessionContinuationDeps
  automatic?: boolean
  onTimeout?: (sessionId: string, continuationId: string) => void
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
    const signal = input.automatic
      ? AbortSignal.timeout(RESTART_CONTINUATION_START_CEILING_MS)
      : undefined
    const unknown = { sessionId: marker.sessionId, outcome: 'unknown' as const }
    const bounded = <T>(work: Promise<T>, fallback: T) =>
      waitForPromiseWithSignal(work, signal).catch((error: unknown) => {
        if (!isAbortSignalReason(signal, error)) {
          throw error
        }
        input.onTimeout?.(marker.sessionId, continuationId)
        return fallback
      })
    const starting = startStructuredAgentSessionContinuation(
      input.deps(marker, signal),
      marker.sessionId,
      marker,
      continuationId
    )
    const started = await bounded(starting, { done: unknown }).finally(() => release?.())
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
    input.verdicts.push(bounded(started.verdict(), unknown).then(settled))
  }
}

/** Automatic actions cap their own start and the wait for a provider answer. */
export function restartActionContinueOne(input: {
  host: StructuredAgentSessionContinuationHost
  automatic: boolean
  capStartCeiling?: (sessionId: string, startedFor: string, ms: number) => () => void
  settled: Parameters<typeof restartContinueOne>[0]['settled']
  verdicts: Promise<void>[]
}): RestartContinueOne {
  return restartContinueOne({
    ...input,
    onTimeout: (sessionId, continuationId) => {
      const deps = continuationDeps(input.host, () => Promise.resolve(false))
      // The send still owns its journal work. Observe a late acceptance without cancelling it.
      void deps
        .awaitDispatched(sessionId, continuationId)
        .catch(() => undefined)
        .then((submission) => {
          const outcome = verdictOf(sessionId, submission)
          if (outcome.outcome === 'continued') {
            return noteOutcome(deps, sessionId, outcome)
          }
        })
    },
    deps: (marker, signal) =>
      continuationDeps(input.host, () => input.host.stillResumable(marker), signal)
  })
}
