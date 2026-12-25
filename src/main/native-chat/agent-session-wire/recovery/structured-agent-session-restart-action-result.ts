import { continuationFailureOutcome } from './structured-agent-session-restart-failure-ledger'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import type { StructuredAgentSessionContinuationOutcome } from './structured-agent-session-restart-continuation'
import type { StructuredAgentSessionResumeOutcome } from './structured-agent-session-restart-resume-runner'
import type {
  StructuredAgentSessionResumeCandidate,
  StructuredAgentSessionResumeFailure
} from './structured-agent-session-restart-resume-set'

export function unstartedRestartRefusals(
  resumed: readonly StructuredAgentSessionResumeOutcome[],
  continued: readonly StructuredAgentSessionContinuationOutcome[]
): StructuredAgentSessionContinuationOutcome[] {
  const refused: StructuredAgentSessionContinuationOutcome[] = []
  const reported = new Set(continued.map((entry) => entry.sessionId))
  for (const outcome of resumed) {
    if (outcome.outcome !== 'resumed' && !reported.has(outcome.sessionId)) {
      reported.add(outcome.sessionId)
      refused.push({
        sessionId: outcome.sessionId,
        outcome: 'refused',
        reason: outcome.reason ?? 'agent_session_resume_refused'
      })
    }
  }
  return refused
}

/** A batch's failure facts from one index (first outcome per chat), so each lookup is constant. */
export function continuationFailuresBySession(
  continued: readonly StructuredAgentSessionContinuationOutcome[]
): {
  failureAfterResume: (sessionId: string) => ReturnType<typeof continuationFailureOutcome> | null
  failureReason: (sessionId: string) => string
} {
  const bySession = new Map<string, StructuredAgentSessionContinuationOutcome>()
  for (const entry of continued) {
    if (!bySession.has(entry.sessionId)) {
      bySession.set(entry.sessionId, entry)
    }
  }
  return {
    failureAfterResume: (sessionId) => {
      const outcome = bySession.get(sessionId)
      return outcome ? continuationFailureOutcome(outcome.outcome) : null
    },
    failureReason: (sessionId) => {
      const outcome = bySession.get(sessionId)
      return outcome?.reason ?? outcome?.outcome ?? 'agent_session_continuation_unknown'
    }
  }
}

/** Failed row refresh logs and omits rows without failing the completed action. */
export async function remainingRestartRows(
  list: () => Promise<StructuredAgentSessionResumeCandidate[]>,
  listFailures: () => Promise<StructuredAgentSessionResumeFailure[]>,
  logger: StructuredAgentSessionLogger
): Promise<{
  sessions?: StructuredAgentSessionResumeCandidate[]
  failed?: StructuredAgentSessionResumeFailure[]
}> {
  let sessions: StructuredAgentSessionResumeCandidate[] | undefined
  let failed: StructuredAgentSessionResumeFailure[] | undefined
  try {
    sessions = await list()
    failed = await listFailures()
  } catch {
    logger.warn('refreshing restart offers after an action failed', {
      scope: 'restart-offer-refresh'
    })
  }
  return {
    ...(sessions === undefined ? {} : { sessions }),
    ...(failed === undefined ? {} : { failed })
  }
}
