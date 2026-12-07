import type { WorkerDockSnapshot } from '../../../../../../../shared/orchestration/dock/worker-dock'
import type { WorkerDockRowView } from './WorkerDockRow'

/** The identity is the current lifecycle; a cached detail can lag it (a metadata-only update
 *  moves the identity alone). The row shows, and Stop is checked against, the identity's state. */
export function withCurrentLifecycle(
  detail: WorkerDockRowView,
  current: WorkerDockSnapshot['identities'][number] | undefined
): WorkerDockRowView {
  if (
    !current ||
    current.dispatchId !== detail.dispatchId ||
    (current.state === detail.state &&
      current.settlement === detail.settlement &&
      current.changedAt === detail.changedAt &&
      current.ownerActionsAvailable === detail.ownerActionsAvailable &&
      Boolean(current.agentAsleep) === Boolean(detail.agentAsleep))
  ) {
    return detail
  }
  const { agentAsleep: _cachedAsleep, ...cached } = detail
  return {
    ...cached,
    state: current.state,
    changedAt: current.changedAt,
    settlement: current.settlement,
    ownerActionsAvailable: current.ownerActionsAvailable,
    ...(current.agentAsleep ? { agentAsleep: true } : {})
  }
}
