import { randomUUID } from 'node:crypto'
import type { StructuredAgentSessionContinuationOutcome } from './structured-agent-session-restart-continuation'
import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionRestartOfferSession } from './structured-agent-session-restart-offer-withdrawal'
import type { RestartContinuationOptions } from './structured-agent-session-restart-resume-contract'
import type { StructuredAgentSessionResumeCandidate } from './structured-agent-session-restart-resume-set'

type Phase = NonNullable<AgentSessionStatusSummary['restartResume']>['phase']

/** Progress belongs to one live action, independent of durable recovery records. */
export function createRestartResumeProgress(
  sessions: ReadonlyMap<string, StructuredAgentSessionRestartOfferSession>,
  publish: ((sessionId: string) => void) | undefined,
  { onReserved, onVerdict }: RestartContinuationOptions = {}
) {
  const operationId = randomUUID()
  const owned = new Map<string, StructuredAgentSessionRestartOfferSession>()
  const skipped: string[] = []
  let active = true
  return {
    skipped,
    /** The chats this action reserved, told before any agent starts; the rest are skipped. */
    reserved(eligible: readonly string[], rows: StructuredAgentSessionResumeCandidate[]): void {
      this.skipExcluded(eligible, rows)
      onReserved?.(rows)
    },
    skipExcluded(requested: readonly string[], admitted: readonly { sessionId: string }[]): void {
      const admittedIds = new Set(admitted.map((entry) => entry.sessionId))
      for (const sessionId of new Set(requested)) {
        if (!admittedIds.has(sessionId)) {
          skipped.push(sessionId)
          this.set(sessionId, 'skipped')
        }
      }
    },
    set(sessionId: string, phase: Phase): void {
      if (phase === 'continued' || phase === 'refused' || phase === 'unconfirmed') {
        onVerdict?.(sessionId)
      }
      if (!active) {
        return
      }
      const session = sessions.get(sessionId)
      if (!session) {
        return
      }
      if (phase === 'queued' || phase === 'skipped') {
        // Excluded requests cannot replace an admitted action’s progress.
        if (
          session.restartResume &&
          (phase === 'skipped' || session.restartResume.phase !== 'skipped')
        ) {
          return
        }
        owned.set(sessionId, session)
      } else if (session.restartResume?.operationId !== operationId) {
        return
      }
      session.restartResume = { operationId, phase }
      publish?.(sessionId)
    },
    verdict(outcome: StructuredAgentSessionContinuationOutcome): void {
      this.set(
        outcome.sessionId,
        outcome.outcome === 'continued'
          ? 'continued'
          : outcome.outcome === 'refused'
            ? 'refused'
            : 'unconfirmed'
      )
    },
    clear(ids?: ReadonlySet<string>): void {
      if (!ids) {
        active = false
      }
      for (const [sessionId, session] of owned) {
        if (ids && !ids.has(sessionId)) {
          continue
        }
        owned.delete(sessionId)
        if (session.restartResume?.operationId !== operationId) {
          continue
        }
        delete session.restartResume
        publish?.(sessionId)
      }
    }
  }
}
