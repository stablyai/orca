import type { FleetModelWait } from '../../../../../shared/orchestration/fleet/orchestration-fleet-projection'

/** Workers whose model went quiet past the model-wait limit, as worker-show and worker-list show
 *  them. In memory only: after a restart a worker reads as plain working until its watch sees the
 *  silence again. Each entry asks its watch whether the silence still holds, so nothing clears it. */
const stalls = new Map<string, FleetModelWait & { stillWaiting: () => boolean }>()

export function recordWorkerModelWaitStall(
  dispatchId: string,
  stall: FleetModelWait,
  stillWaiting: () => boolean
): void {
  for (const [id, entry] of stalls) {
    if (!entry.stillWaiting()) {
      stalls.delete(id)
    }
  }
  stalls.set(dispatchId, { ...stall, stillWaiting })
}

/** The worker's current stall, or undefined once output resumed, its turn ended, or it was never seen. */
export function readWorkerModelWaitStall(dispatchId: string): FleetModelWait | undefined {
  const entry = stalls.get(dispatchId)
  if (!entry) {
    return undefined
  }
  if (!entry.stillWaiting()) {
    stalls.delete(dispatchId)
    return undefined
  }
  return entry.toolReturnedAt === undefined
    ? { since: entry.since }
    : { since: entry.since, toolReturnedAt: entry.toolReturnedAt }
}
