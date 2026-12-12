import { toast } from 'sonner'
import type { FleetTranslate } from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-text'
import { queuedMoveFailureToasts } from '../../../../shared/orchestration/fleet-dashboard/fleet-queued-move'

/** A queued move that could not run at its turn end is told at once, while the page is open. */
export function toastQueuedMoveFailures(t: FleetTranslate, message: unknown): void {
  for (const failure of queuedMoveFailureToasts(t, message)) {
    toast.error(failure.text, { id: failure.id })
  }
}
