/** A dispatch preamble's verdict from its journal submission. */
import { readAgentSessionFailureFact } from '../../../../../../shared/agent-session/failures/agent-session-failure'
import {
  agentSessionFailureDetailText,
  quotedProviderDetail
} from '../../../../../../shared/agent-session/failures/agent-session-failure-quoted-detail'
import type { AgentJournalSubmission } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'

/** A submission reason as a clause: host sentences end in a period, legacy markers do not. */
function reasonClause(reason: string | null | undefined): string {
  return (reason ?? 'no reason given').replace(/[.\s]+$/, '')
}

/** A sent preamble's verdict: acknowledged, or held for its agent; anything else throws. */
export function preambleDispatchState(
  submission: AgentJournalSubmission | undefined
): 'accepted' | 'pending' {
  if (submission?.dispatchState === 'accepted' || submission?.dispatchState === 'pending') {
    return submission.dispatchState
  }
  if (submission?.dispatchState === 'rejected') {
    const fact = readAgentSessionFailureFact(submission.rejection)
    // Name the failure detail unless the reason already quotes it.
    const detail = agentSessionFailureDetailText(fact)
    const quoted = detail ? quotedProviderDetail(detail) : ''
    const detailClause =
      quoted && !submission.reason?.includes(quoted) ? ` Details: ${quoted}.` : ''
    // Definitive rejection gets a typed non-delivery code so the coordinator can retry without a duplicate turn.
    throw new OrchestrationError(
      'dispatch_preamble_undelivered',
      `The dispatch preamble was not delivered${
        submission.rejection ? ` (${submission.rejection.kind})` : ''
      }: ${reasonClause(submission.reason)}.${detailClause}`,
      fact
        ? {
            failureKind: fact.kind,
            ...(fact.agentUpdate ? { agentUpdate: fact.agentUpdate } : {}),
            ...(detail ? { failureDetail: detail } : {})
          }
        : undefined
    )
  }
  // Only accepted proves delivery; adapter/transport unknown requires an outcome_unknown receipt that tells the coordinator to inspect.
  throw new OrchestrationError(
    'operation_unknown',
    `The dispatch preamble was submitted but not acknowledged (${submission?.dispatchState ?? 'unknown'}): ${reasonClause(submission?.reason)}.`
  )
}
