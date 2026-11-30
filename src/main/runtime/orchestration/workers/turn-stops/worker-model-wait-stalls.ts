import type { FleetModelWait } from '../../../../../shared/orchestration/fleet/orchestration-fleet-projection'

/** Workers whose model went quiet past the model-wait limit, as worker-show and worker-list show
 *  them. In memory only: after a restart a worker reads as plain working until its watch sees the
 *  silence again. Owners clear their own entry via the returned disposer on activity or teardown. */
const stalls = new Map<string, FleetModelWait & { stillWaiting: () => boolean }>()

export function recordWorkerModelWaitStall(
  dispatchId: string,
  stall: FleetModelWait,
  stillWaiting: () => boolean
): () => void {
  const entry = { ...stall, stillWaiting }
  stalls.set(dispatchId, entry)
  return () => {
    if (stalls.get(dispatchId) === entry) {
      stalls.delete(dispatchId)
    }
  }
}

export function clearWorkerModelWaitStall(dispatchId: string): void {
  stalls.delete(dispatchId)
}

export function workerModelWaitStallCount(): number {
  return stalls.size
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
