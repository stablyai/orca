import type { OrchestrationDb } from '../db/orchestration-db'
import { readDispatchPlacement } from '../db/hosts/host-work-needs-store'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** Where placement put this worker and why, for its dock row; absent when nothing placed it. */
export function workerDockPlacement(
  db: OrchestrationDb,
  dispatchId: string
): { host: string; why: string } | undefined {
  const explanation = readDispatchPlacement(db, dispatchId)
  const chosen = isRecord(explanation) && isRecord(explanation.chosen) ? explanation.chosen : null
  return chosen && typeof chosen.name === 'string' && typeof chosen.why === 'string'
    ? { host: chosen.name, why: chosen.why }
    : undefined
}

/** The entry field, present only when placement chose the host. */
export function workerDockPlacementField(
  db: OrchestrationDb,
  dispatchId: string
): { placement?: { host: string; why: string } } {
  const placement = workerDockPlacement(db, dispatchId)
  return placement ? { placement } : {}
}
