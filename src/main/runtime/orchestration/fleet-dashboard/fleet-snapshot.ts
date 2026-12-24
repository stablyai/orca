import { errorMessage } from '#shared/errors/error-message'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { listFleetEvents } from '../db/fleet/fleet-event-store'
import { hasQueuedMoves } from '../db/fleet/queued-move-store'
import { listHostDrains } from '../db/hosts/host-drain-store'
import { listOpenHostJobs } from '../db/hosts/host-job-store'
import { listHostPools, listPoolMembers } from '../db/hosts/host-pool-store'
import { withHostFits } from '../hosts/host-fit-inputs'
import { waitingStarts } from '../hosts/host-placement-wait'
import { listRegisteredHosts } from '../hosts/host-registry'
import { listProjectLimitStatus } from '../hosts/project-limit-admin'
import { hostFullReason, hostRoom } from '../../../../shared/orchestration/hosts/host-resource-fit'
import { startNeeds } from '../hosts/host-start-needs'
import { observedRamMib } from '../db/hosts/work-usage-store'
import type {
  FleetHost,
  FleetHostJob,
  FleetPool,
  FleetSnapshot
} from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import type { FederationServerLease } from '../../../../shared/orchestration/federation/federation-lease-contract'
import { coordinatorReplicaStatus } from './coordinator-replica-status'
import { noteFleetChanged } from './fleet-event-bus'
import { listFleetHostWorkers } from './fleet-host-workers'
import { COORDINATOR_HOST_ID } from '../../../../shared/orchestration/hosts/host-registry-contract'
import { cachedPoolHeadroom } from './fleet-pool-headroom'
import { fleetJobView } from './fleet-job-view'
import { withFleetWorkerAccounts } from './fleet-worker-accounts'
import { getCredentialGateway } from '../../../credential-gateway/credential-gateway-runtime'
import { rememberWorkerAccountsSnapshot } from '../worker-accounts/worker-account-room'

export const FLEET_SNAPSHOT_EVENTS = 50

function errorText(error: unknown): string {
  return errorMessage(error)
}

function leaseView(lease: FederationServerLease | undefined): FleetHost['lease'] {
  if (!lease) {
    return null
  }
  const { lastSeenAt, suspectSince, awaySince, awayReason, lostAt, lostReason } = lease
  const { condition, awayExpected, evidence } = lease
  return {
    lastSeenAt,
    suspectSince,
    awaySince,
    awayReason,
    lostAt,
    lostReason,
    condition,
    awayExpected,
    evidence
  }
}

/** Hosts from stored facts and leases only: building it never asks a host anything. */
async function readHosts(runtime: OrcaRuntimeService): Promise<FleetHost[]> {
  const db = runtime.getOrchestrationDb()
  const listed = await listRegisteredHosts(runtime, { refresh: 'never' })
  const leases = new Map(
    runtime
      .getFederationLeases()
      .list()
      .servers.map((lease) => [lease.environmentId, lease])
  )
  const drains = listHostDrains(db)
  // Drains pause while Fleet is off; the first read after it is back carries them on.
  if (
    [...drains.values()].some((d) =>
      d.workers.some((w) => w.state === 'waiting_for_turn' || w.state === 'moving')
    )
  ) {
    void import('./fleet-drain-runner').then(({ resumeHostDrains }) => resumeHostDrains(runtime))
  }
  // Queued moves pause the same way.
  if (hasQueuedMoves(db)) {
    void import('./queued-moves/queued-move-runner').then(({ resumeQueuedMoves }) =>
      resumeQueuedMoves(runtime)
    )
  }
  const jobs = new Map<string, FleetHostJob[]>()
  for (const job of listOpenHostJobs(db)) {
    const view = fleetJobView(job)
    jobs.set(job.environmentId, [...(jobs.get(job.environmentId) ?? []), view])
  }
  // What an agent start with no sizing of its own would ask for now.
  const nextStart = startNeeds({}, (kind) => observedRamMib(db, kind)).needs
  // Workers on other hosts run on this computer's accounts only through its credential gateway.
  const accounts = getCredentialGateway()
    ? await runtime
        .getAccountsSnapshot()
        .then(rememberWorkerAccountsSnapshot)
        .catch(() => null)
    : null
  return withHostFits(db, listed, {}).map(
    ({ probeError: _probeError, logins: _logins, fit, ...host }) => ({
      ...host,
      ...(fit ? { room: { ...hostRoom(fit), full: hostFullReason(host, fit, nextStart) } } : {}),
      lease: leaseView(leases.get(host.environmentId)),
      // Activity is read from this computer's own statuses, so only its own workers carry it.
      workers:
        host.environmentId === COORDINATOR_HOST_ID
          ? listFleetHostWorkers(db, host.environmentId, runtime)
          : withFleetWorkerAccounts(db, accounts, listFleetHostWorkers(db, host.environmentId)),
      jobs: jobs.get(host.environmentId) ?? [],
      drain: drains.get(host.environmentId) ?? null
    })
  )
}

function readPools(runtime: OrcaRuntimeService): FleetPool[] {
  const db = runtime.getOrchestrationDb()
  return listHostPools(db).map((pool) => {
    const read = cachedPoolHeadroom(pool, noteFleetChanged)
    return {
      pool,
      members: listPoolMembers(db, pool.name).map(({ recipeResult: _result, ...member }) => member),
      waiting: waitingStarts(pool.name),
      headroom: read.headroom,
      ...(read.error ? { headroomError: read.error } : {}),
      headroomAt: read.at
    }
  })
}

/** Everything the dashboard shows, each section read apart so one failure leaves the rest. */
export async function readFleetSnapshot(runtime: OrcaRuntimeService): Promise<FleetSnapshot> {
  const db = runtime.getOrchestrationDb()
  const section = async <T>(
    read: () => T[] | Promise<T[]>
  ): Promise<{ items: T[]; error?: string }> => {
    try {
      return { items: await read() }
    } catch (error) {
      console.warn('[fleet] a snapshot section failed', error)
      return { items: [], error: errorText(error) }
    }
  }
  const [hosts, pools, projects, events] = await Promise.all([
    section(() => readHosts(runtime)),
    section(() => readPools(runtime)),
    section(() => listProjectLimitStatus(runtime).projects),
    section(() => listFleetEvents(db, { limit: FLEET_SNAPSHOT_EVENTS }))
  ])
  return {
    at: new Date().toISOString(),
    coordinator: coordinatorReplicaStatus(),
    hosts,
    pools,
    projects,
    events
  }
}
