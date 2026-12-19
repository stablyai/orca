import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { OrchestrationSessionCaller } from '../../runtime/orchestration/addressing/orchestration-caller-identity'
import { placeWorkerStart } from '../../runtime/orchestration/hosts/host-worker-start-placement'
import { formatPlacementExplanation } from '../../../shared/orchestration/hosts/host-placement-explain'

/**
 * A run's place on a fleet host: what placement chose (with the selectors, budgets, quotas and
 * reasons `worker-start --on` uses) and the hold it keeps there until `release`. A pool pod's
 * agent slots are counted by that hold and, once the run's Dispatch exists, by its recorded needs.
 */
export type FleetRunSlot = {
  /** null: placement chose this computer (only for a selector that allows it). */
  environmentId: string | null
  /** The start's params for that host, placement inputs removed. */
  values: Record<string, unknown>
  /** The request key placement recorded the run's needs under. */
  key: string | undefined
  why: string | undefined
  release: () => void
}

export async function takeFleetRunSlot(
  runtime: OrcaRuntimeService,
  values: Record<string, unknown>,
  caller: OrchestrationSessionCaller,
  requestId: string
): Promise<FleetRunSlot> {
  const placed = await placeWorkerStart(runtime, values, { orchestrationCaller: caller }, requestId)
  const on = typeof placed.values.on === 'string' ? placed.values.on : null
  const lines = placed.explanation ? formatPlacementExplanation(placed.explanation) : []
  return {
    environmentId: on,
    values: placed.values,
    key: placed.key,
    why: [...lines, placed.note].filter(Boolean).join('\n') || undefined,
    release: placed.release
  }
}
