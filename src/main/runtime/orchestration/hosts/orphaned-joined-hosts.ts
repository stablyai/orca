import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { listEnvironments } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { WORKER_TUNNEL_HOST_SUFFIX } from '../../../../shared/remote-runtime/requests/remote-runtime-tunnel-dialer'
import { readServerLease } from '../db/federation/federation-lease-store'
import { listActiveHostWork } from '../db/hosts/host-load'
import type { HostRemovedReason } from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import { forgetReplacedWorker, getJoinedWorker } from '../worker-join/joined-worker-store'
import { coordinatorWorkerTunnels } from '../worker-join/coordinator-worker-tunnels-instance'
import { retireFleetHost, type RetireRuntime } from './fleet-host-retirement'

/** A join pairs before it stores its member row: a pairing this young may be one under way. */
const JOIN_IN_PROGRESS_MS = 10 * 60_000

function isTunnelEndpoint(endpoint: string): boolean {
  try {
    return new URL(endpoint).hostname.toLowerCase().endsWith(WORKER_TUNNEL_HOST_SUFFIX)
  } catch {
    return false
  }
}

/**
 * A pool member whose pod or pool is gone: retired now when nothing runs there. Else only its join
 * identity goes now; retiring it would let liveness write a lease-only row back while its work
 * still counts, so the sweep below retires it once lease-lost handling moved that work.
 */
export async function retireGoneMember(
  runtime: RetireRuntime,
  environmentId: string,
  reason: HostRemovedReason
): Promise<'retired' | 'deferred'> {
  const db = runtime.getOrchestrationDb()
  if (listActiveHostWork(db, environmentId).length > 0) {
    const worker = getJoinedWorker(db, environmentId)
    if (worker && forgetReplacedWorker(db, environmentId)) {
      coordinatorWorkerTunnels()?.disconnect(worker.tunnelId)
    }
    return 'deferred'
  }
  await retireFleetHost(runtime, environmentId, { reason, revokeInstallation: false })
  return 'retired'
}

/** Members a join replaced (their rows already went): retired as gone members. */
export function retireReplacedMembers(runtime: RetireRuntime, environmentIds: readonly string[]) {
  for (const environmentId of environmentIds) {
    void retireGoneMember(runtime, environmentId, 'pod-replaced').catch((error: unknown) =>
      console.warn(
        '[fleet] could not retire a replaced member:',
        error instanceof Error ? error.message : error
      )
    )
  }
}

/**
 * Pairings this coordinator made through a worker tunnel whose joined member is gone (forgotten
 * when its pod rejoined, by older builds without retiring it): no tunnel can reach them again.
 * Each is retired once nothing runs there. Manually paired servers never have a tunnel endpoint.
 */
export async function retireOrphanedJoinedHosts(runtime: RetireRuntime): Promise<number> {
  const db = runtime.getOrchestrationDb()
  const environments = await listEnvironments(getAppEnvironment().getPath('userData'))
  let retired = 0
  for (const environment of environments) {
    const tunnelOnly =
      environment.endpoints.length > 0 &&
      environment.endpoints.every((entry) => isTunnelEndpoint(entry.endpoint))
    if (
      !tunnelOnly ||
      Date.now() - environment.createdAt < JOIN_IN_PROGRESS_MS ||
      getJoinedWorker(db, environment.id)?.state === 'joined' ||
      readServerLease(db, environment.id)?.state === 'live' ||
      listActiveHostWork(db, environment.id).length > 0
    ) {
      continue
    }
    const done = await retireFleetHost(runtime, environment.id, {
      reason: 'pod-replaced',
      revokeInstallation: false
    })
    retired += done ? 1 : 0
  }
  return retired
}
