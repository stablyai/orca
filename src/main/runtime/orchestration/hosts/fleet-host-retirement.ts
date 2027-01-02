import type { LeaseSourceRuntime } from './host-lease-states'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import {
  listEnvironments,
  removeEnvironment
} from '#shared/remote-runtime/host-store/runtime-environment-store'
import type { HostRemovedReason } from '#shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import {
  notifyRuntimeEnvironmentRemoved,
  runAfterRuntimeEnvironmentRemoval
} from '../../environments/catalog/runtime-environment-removal-hooks'
import type { OrchestrationDb } from '../db/orchestration-db'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { readServerLease } from '../db/federation/federation-lease-store'
import { endHostDrain } from '../db/hosts/host-drain-store'
import { clearFleetRole } from '../db/hosts/host-fleet-role-store'
import { listPoolMembers } from '../db/hosts/host-pool-store'
import { getStoredHost } from '../db/hosts/host-registry-store'
import { clearQueuedMove, listQueuedMoves } from '../db/fleet/queued-move-store'
import { noteFleetChanged, recordFleetEvent } from '../fleet-dashboard/fleet-event-bus'
import {
  forgetReplacedWorker,
  getJoinedWorker,
  retireInstallationOf,
  retireJoinedWorker,
  type StoredJoinedWorker
} from '../worker-join/joined-worker-store'
import { coordinatorWorkerTunnels } from '../worker-join/coordinator-worker-tunnels-instance'
import { forgetParkedPod } from '../worker-join/pool-manager/parked-pool-pods'
import { forgetHostLease } from './host-liveness-hooks'

export type RetireRuntime = {
  parts: { orchestration: Pick<OrcaRuntimeService['parts']['orchestration'], 'getOrchestrationDb'> }
} & LeaseSourceRuntime

export type FleetHostRetirement = {
  reason: HostRemovedReason
  /** The owner's removal: its installation never joins again. A pool's own retirements leave it
   *  free, so a pod that comes back joins as a new host through its pool's admission. */
  revokeInstallation: boolean
  fencedWorkers?: number
  /** A pairing the store refuses to drop (managed elsewhere) fails the call instead of a warning. */
  requirePairingRemoved?: boolean
  /** The caller's joined row, read before a retirement already under way could delete it. */
  joined?: StoredJoinedWorker | null
}

export type RetiredHost = { environmentId: string; name: string; pool: string | null }

const userDataPath = (): string => getAppEnvironment().getPath('userData')

const inFlight = new Map<string, Promise<RetiredHost | null>>()

/**
 * The one way a fleet host is retired for good: it leaves host-list, Fleet, Workers and Runs on,
 * cannot come back on what this coordinator issued it, and its history keeps naming it. Null when
 * nothing of it was left to retire. Work already settled stays in the history untouched.
 */
export function retireFleetHost(
  runtime: RetireRuntime,
  environmentId: string,
  retirement: FleetHostRetirement
): Promise<RetiredHost | null> {
  const running = inFlight.get(environmentId)
  if (running) {
    return afterRunning(runtime, environmentId, retirement, running)
  }
  const step = runRetirement(runtime, environmentId, retirement).finally(() =>
    inFlight.delete(environmentId)
  )
  inFlight.set(environmentId, step)
  return step
}

/** A call that found a retirement under way: what it asks beyond that one is done after it. */
async function afterRunning(
  runtime: RetireRuntime,
  environmentId: string,
  retirement: FleetHostRetirement,
  running: Promise<RetiredHost | null>
): Promise<RetiredHost | null> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const worker = retirement.joined ?? getJoinedWorker(db, environmentId)
  const done = await running.catch(() => null)
  if (retirement.revokeInstallation && worker) {
    retireInstallationOf(db, worker)
  }
  if (retirement.requirePairingRemoved) {
    const paired = (await listEnvironments(userDataPath())).some((e) => e.id === environmentId)
    if (paired) {
      throw new Error(`${done?.name ?? environmentId} could not be unpaired; try again.`)
    }
  }
  return done
}

async function runRetirement(
  runtime: RetireRuntime,
  environmentId: string,
  retirement: FleetHostRetirement
): Promise<RetiredHost | null> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const joined = getJoinedWorker(db, environmentId)
  const paired = (await listEnvironments(userDataPath()).catch(() => [])).find(
    (environment) => environment.id === environmentId
  )
  const lease = readServerLease(db, environmentId)
  if (!paired && !lease && joined?.state !== 'joined') {
    return null
  }
  const name = lease?.environmentName ?? paired?.name ?? joined?.name ?? environmentId
  const pool = poolOf(db, environmentId, joined?.pool ?? null)
  // First, while the rows that name it still exist: the history reads its name and pool from here.
  recordFleetEvent(db, {
    kind: 'host_removed',
    environmentId,
    name,
    pool,
    dispatchId: null,
    reason: retirement.reason,
    ...(retirement.fencedWorkers ? { fencedWorkers: retirement.fencedWorkers } : {})
  })
  revokeJoinIdentity(db, environmentId, retirement.revokeInstallation)
  await revokeGatewayAccess(runtime, environmentId)
  forgetPlacementState(db, environmentId, name)
  if (paired) {
    try {
      await removeEnvironment(userDataPath(), environmentId)
    } catch (error) {
      if (retirement.requirePairingRemoved) {
        throw error
      }
      console.warn(
        '[fleet] could not remove the paired server:',
        error instanceof Error ? error.message : error
      )
    }
  }
  // After the pairing went, so no probe brings the lease back.
  forgetHostLease(runtime, environmentId)
  if (paired) {
    await runAfterRuntimeEnvironmentRemoval(environmentId)
    notifyRuntimeEnvironmentRemoved(environmentId)
  }
  noteFleetChanged()
  return { environmentId, name, pool }
}

/** The pool it was a member of; a joined pod's row may be gone, its pool label is not. */
function poolOf(db: OrchestrationDb, environmentId: string, joinedPool: string | null) {
  const stored = getStoredHost(db, environmentId)
  return (
    joinedPool ??
    listPoolMembers(db).find((member) => member.environmentId === environmentId)?.pool ??
    (stored?.hostClass === 'ephemeral' ? (stored.labels.pool ?? null) : null)
  )
}

/** Its tunnel credential stops resuming at once; the tunnel it holds now closes. */
function revokeJoinIdentity(
  db: OrchestrationDb,
  environmentId: string,
  revokeInstallation: boolean
): void {
  const worker = getJoinedWorker(db, environmentId)
  if (!worker) {
    return
  }
  if (revokeInstallation) {
    retireJoinedWorker(db, environmentId)
  } else {
    forgetReplacedWorker(db, environmentId)
  }
  coordinatorWorkerTunnels()?.disconnect(worker.tunnelId)
}

/** Its credential gateway certificate and every launch token issued to it end now. */
async function revokeGatewayAccess(runtime: RetireRuntime, environmentId: string): Promise<void> {
  try {
    const { revokeGatewayLaunchesOfEnvironment } =
      await import('./credential-gateway/credential-gateway-runtime')
    revokeGatewayLaunchesOfEnvironment(runtime, environmentId)
  } catch (error) {
    console.warn(
      '[fleet] could not revoke the host’s gateway access:',
      error instanceof Error ? error.message : error
    )
  }
}

/** Drain, worker role, parking and moves queued to it: nothing is placed on or waits for it. */
function forgetPlacementState(db: OrchestrationDb, environmentId: string, name: string): void {
  endHostDrain(db, environmentId)
  clearFleetRole(db, environmentId)
  forgetParkedPod(environmentId)
  for (const move of listQueuedMoves(db)) {
    if (move.to === environmentId || move.to === name) {
      clearQueuedMove(db, move.dispatchId)
    }
  }
}
