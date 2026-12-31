import { dispatchReadsMail } from '../../../../orchestration/db/dispatch-mailbox-selection'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { DispatchContextRow } from '../../../../orchestration/db/orchestration-records'

/** Why no worker reads this Dispatch's mailbox; null while one does. A stopped one names its worker's
 *  state, since the Dispatch stays open until the stop is proven. */
export function unreadDispatchRefusal(
  db: OrchestrationDb,
  dispatch: Pick<DispatchContextRow, 'id' | 'status' | 'capability_revoked_at'>
): string | null {
  if (dispatchReadsMail(dispatch)) {
    return null
  }
  const open = dispatch.status === 'pending' || dispatch.status === 'dispatched'
  const worker = open ? db.workerDispatches.getWorkerDispatch(dispatch.id) : undefined
  return `Dispatch ${dispatch.id} is ${worker?.state ?? dispatch.status}; its worker will never read that mailbox.`
}
