import type { FleetModelWait } from '../../../../../shared/orchestration/fleet/orchestration-fleet-projection'

/** Workers whose model went quiet past the model-wait limit, as worker-show and worker-list show
 *  them. In memory only: after a restart a worker reads as plain working until its watch sees the
 *  silence again. Owners clear their own entry via the returned disposer on activity or teardown;
 *  reads only project the map without side effects. */
const stalls = new Map<string, FleetModelWait>()

export function recordWorkerModelWaitStall(dispatchId: string, stall: FleetModelWait): () => void {
  const entry: FleetModelWait =
    stall.toolReturnedAt === undefined
      ? { since: stall.since, ...(stall.toolName ? { toolName: stall.toolName } : {}) }
      : {
          since: stall.since,
          toolReturnedAt: stall.toolReturnedAt,
          ...(stall.toolName ? { toolName: stall.toolName } : {})
        }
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
  return entry.toolReturnedAt === undefined
    ? { since: entry.since, ...(entry.toolName ? { toolName: entry.toolName } : {}) }
    : {
        since: entry.since,
        toolReturnedAt: entry.toolReturnedAt,
        ...(entry.toolName ? { toolName: entry.toolName } : {})
      }
}
