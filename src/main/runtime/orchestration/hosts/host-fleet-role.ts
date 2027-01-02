import type { OrchestrationDb } from '../db/orchestration-db'
import { clearFleetRole, readFleetRoles } from '../db/hosts/host-fleet-role-store'
import { endHostDrain } from '../db/hosts/host-drain-store'
import { listOpenHostJobs } from '../db/hosts/host-job-store'
import { listPoolMembers } from '../db/hosts/host-pool-store'
import { listJoinedWorkers } from '../worker-join/joined-worker-store'
import { isWorkerFleetOn, type WorkerFleetHost } from '../federation/worker-fleet-switch'
import { COORDINATOR_HOST_ID } from '#shared/orchestration/hosts/host-registry-contract'
import type {
  HostFleetRole,
  HostWorkerVia
} from '#shared/orchestration/hosts/host-fleet-role-contract'

export type HostRoleView = { fleetRole: HostFleetRole; workerVia: HostWorkerVia | null }

type Server = { environmentId: string; peerFingerprint: string | null }

/** A host leaving the fleet has left once nothing of this coordinator's runs there any more. The
 *  drain its leaving started ends with it; a drain the owner set before stays. */
function settleStopping(
  db: OrchestrationDb,
  environmentId: string,
  load: number,
  drainOwned: boolean
): boolean {
  const jobs = listOpenHostJobs(db).some((job) => job.environmentId === environmentId)
  if (load > 0 || jobs) {
    return false
  }
  clearFleetRole(db, environmentId)
  if (drainOwned) {
    endHostDrain(db, environmentId)
  }
  return true
}

/**
 * Each host's fleet role, or an empty map while the worker fleet is off (every host then takes
 * work as before). Workers: this coordinator, joined workers, pool members and hosts the owner
 * turned into workers under their current pairing; every other paired server is a remote host.
 * A leaving host with nothing left running there is settled here (its role row cleared), so the
 * next listing sees it remote without a sweep of its own.
 */
export function resolveHostRoles(
  runtime: WorkerFleetHost & {
    parts: { orchestration: { getOrchestrationDb(): OrchestrationDb } }
  },
  servers: readonly Server[],
  loads: ReadonlyMap<string, number>
): Map<string, HostRoleView> {
  const roles = new Map<string, HostRoleView>()
  if (!isWorkerFleetOn(runtime)) {
    return roles
  }
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const joined = new Set(
    listJoinedWorkers(db).flatMap((w) => (w.state === 'joined' ? [w.environmentId] : []))
  )
  const members = new Set(listPoolMembers(db).flatMap((m) => m.environmentId ?? []))
  const owned = readFleetRoles(
    db,
    new Map(servers.map((s) => [s.environmentId, s.peerFingerprint]))
  )
  roles.set(COORDINATOR_HOST_ID, { fleetRole: 'worker', workerVia: 'coordinator' })
  for (const { environmentId } of servers) {
    const stored = owned.get(environmentId)
    if (joined.has(environmentId)) {
      roles.set(environmentId, { fleetRole: 'worker', workerVia: 'join' })
    } else if (members.has(environmentId)) {
      roles.set(environmentId, { fleetRole: 'worker', workerVia: 'pool' })
    } else if (stored?.role === 'worker') {
      roles.set(environmentId, { fleetRole: 'worker', workerVia: 'owner' })
    } else if (
      stored?.role === 'stopping' &&
      !settleStopping(db, environmentId, loads.get(environmentId) ?? 0, stored.drainOwned)
    ) {
      roles.set(environmentId, { fleetRole: 'stopping', workerVia: 'owner' })
    } else {
      roles.set(environmentId, { fleetRole: 'remote', workerVia: null })
    }
  }
  return roles
}
