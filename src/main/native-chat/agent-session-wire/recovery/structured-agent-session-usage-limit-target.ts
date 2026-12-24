import { manualAccountMovesEnabled } from '../../../runtime/agent-session/launch/structured-agent-account-route'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import { usageLimitAttributionBindingHolds } from './structured-agent-session-usage-limit-relaunch'
import { isUsageLimitChatOpen } from './structured-agent-session-usage-limit-disposition'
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
  return agentSessionFailureWords(
    agentSessionFailureFact('notDelivered', {
      neverReachedAgent: true,
      refusal: {
        code: 'agent_session_operation_invalid',
        details: { reason: 'continuationSuperseded' }
      }
    }),
    { surface: 'rejection', retryControl: true }
  )
}

export function selectedMoveTarget(
  host: UsageLimitContinueDeps['host']
): NonNullable<UsageLimitContinueDeps['moveTarget']> {
  return ({ record, provider, binding, cut }) => {
    if (!manualAccountMovesEnabled(provider) || record.location.wslDistro !== null) {
      return { kind: 'unchanged' }
    }
    const auto = host.usageLimitAutoContinue
    const adapter = auto?.automaticSwitchAdapters?.get(provider)
    const terminal = adapter?.terminal
    const id = record.sessionId
    if (!terminal || !adapter?.idle() || !usageLimitAttributionBindingHolds(id, host, binding)) {
      return { kind: 'wait' }
    }
    const accountId = terminal.hostAccount()
    const revision = terminal.accountRevision?.()
    const current = () => {
      const latest = host.store.getRecord(id)
      return (
        latest?.provider === provider &&
        latest.usageLimitContinueCancel?.turnItemId !== cut.turnItemId &&
        isUsageLimitChatOpen(host.store, id) &&
        adapter.idle() &&
        terminal.accountRevision?.() === revision &&
        terminal.hostAccount() === accountId &&
        auto?.accountWitness?.(provider) === binding.witness
      )
    }
    return { kind: 'move', target: { accountId, current } }
  }
}
