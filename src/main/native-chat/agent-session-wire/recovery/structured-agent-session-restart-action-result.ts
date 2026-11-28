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
  const seen = new Set(continued.map(({ sessionId }) => sessionId))
  for (const { sessionId, outcome, reason } of resumed) {
    if (outcome !== 'resumed' && !seen.has(sessionId)) {
      seen.add(sessionId)
      refused.push({
        sessionId,
        outcome: 'refused',
        reason: reason ?? 'agent_session_resume_refused'
      })
    }
  }
  return refused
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
  const [sessions, failed] = await Promise.allSettled([list(), listFailures()])
  if (sessions.status === 'rejected' || failed.status === 'rejected') {
    logger.warn('refreshing restart offers after an action failed', {
      scope: 'restart-offer-refresh'
    })
  }
  return {
    ...(sessions.status === 'fulfilled' ? { sessions: sessions.value } : {}),
    ...(failed.status === 'fulfilled' ? { failed: failed.value } : {})
  }
}
