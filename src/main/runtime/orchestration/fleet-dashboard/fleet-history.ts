import type { OrcaRuntimeService } from '../../orca-runtime'
import { readServerLease } from '../db/federation/federation-lease-store'
import { listFleetHistoryPods, listFleetHistoryWork } from '../db/fleet/fleet-history-store'
import { removedHostName } from '../db/fleet/fleet-event-store'
import {
  FLEET_HISTORY_DEFAULT_HOURS,
  FLEET_HISTORY_DEFAULT_LIMIT,
  type FleetHistory
} from '#shared/orchestration/fleet-dashboard/fleet-history-contract'
import { COORDINATOR_HOST_ID } from '#shared/orchestration/hosts/host-registry-contract'

/** Finished work and pod changes this coordinator stored, from its own database only. */
export function readFleetHistory(
  runtime: {
    parts: {
      orchestration: Pick<OrcaRuntimeService['parts']['orchestration'], 'getOrchestrationDb'>
    }
  },
  params: { hours?: number; limit?: number },
  nowMs = Date.now()
): FleetHistory {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const hours = params.hours ?? FLEET_HISTORY_DEFAULT_HOURS
  const limit = params.limit ?? FLEET_HISTORY_DEFAULT_LIMIT
  const since = new Date(nowMs - hours * 3_600_000).toISOString()
  const { work, truncated } = listFleetHistoryWork(db, since, limit)
  const names = new Map<string, string | null>()
  const nameOf = (environmentId: string): string | null => {
    if (!names.has(environmentId)) {
      names.set(
        environmentId,
        readServerLease(db, environmentId)?.environmentName ?? removedHostName(db, environmentId)
      )
    }
    return names.get(environmentId) ?? null
  }
  return {
    at: new Date(nowMs).toISOString(),
    since,
    work: work.map((item) =>
      item.place.name !== null || item.place.environmentId === COORDINATOR_HOST_ID
        ? item
        : { ...item, place: { ...item.place, name: nameOf(item.place.environmentId) } }
    ),
    pods: listFleetHistoryPods(db, since, limit),
    truncated
  }
}
