import type { TargetAccount } from '../../../runtime/agent-session/launch/structured-agent-account-route'
import type { RestartSelection } from '../host/structured-agent-session-account-move-transition'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'

/** Remember a failed check at the actual launch or delivery barrier. Rechecking after
 * an unrelated failure could misclassify that failure as safe to retry. */
export class UsageLimitTarget implements TargetAccount {
  readonly accountId: string | null
  stale = false

  constructor(private readonly target: TargetAccount) {
    this.accountId = target.accountId
  }

  current = () => {
    this.stale ||= !this.target.current()
    return !this.stale
  }
}

// Only this in-memory refusal was produced by the stale target check for the current send.
export const staleUsageLimitRefusal = agentSessionFailureFact('notDelivered', {
  neverReachedAgent: true,
  refusal: {
    code: 'agent_session_operation_invalid',
    details: { reason: 'continuationSuperseded' }
  }
})

export function staleUsageLimitRejection(
  selection: RestartSelection | undefined,
  id: string | null
) {
  if (
    selection?.messageId !== id ||
    !('targetAccount' in selection) ||
    !(selection.targetAccount instanceof UsageLimitTarget) ||
    !selection.targetAccount.stale
  ) {
    return undefined
  }
  return agentSessionFailureWords(staleUsageLimitRefusal, {
    surface: 'rejection',
    retryControl: true
  })
}
