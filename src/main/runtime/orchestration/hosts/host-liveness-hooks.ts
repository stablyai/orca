import type { LeaseSourceRuntime } from './host-lease-states'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { OrchestrationDb } from '../db/orchestration-db'
import { listOpenHostJobs } from '../db/hosts/host-job-store'
import { listPoolMembers } from '../db/hosts/host-pool-store'
import { parkedPoolPods } from '../worker-join/pool-manager/parked-pool-pods'
import { readServerLease } from '../db/federation/federation-lease-store'
import { listJoinedWorkers } from '../worker-join/joined-worker-store'
import { isConnected } from '../worker-join/pool-manager/pool-pod-members'
import { isPoolManagerHost } from '../worker-join/pool-manager/pool-manager-hosts'
import { listStoredHosts } from '../db/hosts/host-registry-store'
import type { FederationAwayReason } from '#shared/orchestration/federation/federation-lease-contract'
import { COORDINATOR_HOST_ID } from '#shared/orchestration/hosts/host-registry-contract'

/** A runtime with its liveness lease monitor. */
export type LivenessRuntime = {
  parts: { orchestration: Pick<OrcaRuntimeService['parts']['orchestration'], 'getOrchestrationDb'> }
} & LeaseSourceRuntime

const hooked = new WeakSet<object>()

/**
 * Tells liveness what the registry knows: servers running this coordinator's command jobs (they
 * keep a lease with no worker there), pool members suspended on purpose or parked (pod deleted,
 * volume kept) (away, never lost by silence), and which servers pool evidence covers. Once per
 * runtime; skipped without liveness.
 */
export function installHostLivenessHooks(runtime: LivenessRuntime): void {
  if (hooked.has(runtime)) {
    return
  }
  hooked.add(runtime)
  const monitor = runtime.parts.orchestration.getFederationLeases()
  const db = () => runtime.parts.orchestration.getOrchestrationDb()
  const busy = (): ReadonlySet<string> =>
    new Set(
      listOpenHostJobs(db())
        .map((job) => job.environmentId)
        .filter((environmentId) => environmentId !== COORDINATOR_HOST_ID)
    )
  // A silent laptop counts as away (not suspect), so its Runs are told how to recover its work.
  const away = (): Map<string, FederationAwayReason> =>
    new Map<string, FederationAwayReason>([
      ...listStoredHosts(db()).flatMap((host) =>
        host.hostClass === 'laptop' ? [[host.environmentId, 'laptop_silent'] as const] : []
      ),
      ...[...poolAwayIds(db())].map((id) => [id, 'pool_suspended'] as const)
    ])
  // Pool members are the servers the recipe's evidence (e.g. their pods) can speak for.
  const evidenceScope = (): ReadonlySet<string> =>
    new Set(listPoolMembers(db()).flatMap((member) => member.environmentId ?? []))
  monitor.providers.registerBusyServers(busy)
  monitor.providers.registerJoinedServers(() => joinedPoolPods(db()))
  monitor.registerAwayProvider(away)
  monitor.providers.registerEvidenceScope(evidenceScope)
}

/** Suspended on purpose by its pool, or parked: not dialled, and never lost by its silence. */
function poolAwayIds(db: OrchestrationDb): Set<string> {
  return new Set([
    ...listPoolMembers(db).flatMap((member) =>
      member.environmentId && SLEEPING.has(member.state) ? [member.environmentId] : []
    ),
    ...parkedPoolPods()
  ])
}

/** Pool pods whose tunnel is up (managers take no work and need no lease). */
function joinedPoolPods(db: OrchestrationDb): Set<string> {
  return new Set(
    listJoinedWorkers(db).flatMap((worker) =>
      worker.state === 'joined' &&
      worker.pool !== null &&
      isConnected(worker) &&
      !isPoolManagerHost(db, worker.environmentId)
        ? [worker.environmentId]
        : []
    )
  )
}

const SLEEPING: ReadonlySet<string> = new Set(['suspending', 'suspended', 'resuming'])

/** A retired host leaves liveness for good: the monitor drops its lease and never probes it again. */
export function forgetHostLease(runtime: LivenessRuntime, environmentId: string): void {
  runtime.parts.orchestration.getFederationLeases().forgetServer(environmentId)
}

/** Liveness probes this host now (e.g. its pod reconnected, maybe recreated), so its lease's
 *  incarnation is current at once rather than at the next idle probe. */
export function recheckHostLease(runtime: LivenessRuntime, environmentId: string): void {
  const monitor = runtime.parts.orchestration.getFederationLeases()
  monitor.providers.recheck(environmentId)
  monitor.ensure(true)
}

/** Starts liveness's probe loop now (e.g. a job just started on a server it was not watching). */
export function ensureHostLeases(runtime: LivenessRuntime): void {
  installHostLivenessHooks(runtime)
  runtime.parts.orchestration.getFederationLeases().ensure()
}

/** A pool pod joined, or came back on its kept volume: liveness leases it now, not at its next idle
 *  check, so placement takes it like the pool's first pod. A pod its pool reports deleted is written
 *  away now too, so its work resumes without waiting for the next probe round. */
export function leaseJoinedPoolPods(runtime: LivenessRuntime): void {
  installHostLivenessHooks(runtime)
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const away = poolAwayIds(db)
  if (
    [...joinedPoolPods(db)].some((environmentId) => {
      const lease = readServerLease(db, environmentId)
      return (
        !lease ||
        (lease.state === 'away' &&
          lease.awayReason === 'pool_suspended' &&
          !away.has(environmentId))
      )
    }) ||
    [...parkedPoolPods()].some((environmentId) => {
      const state = readServerLease(db, environmentId)?.state
      return state === 'live' || state === 'suspect'
    })
  ) {
    runtime.parts.orchestration.getFederationLeases().ensure(true)
  }
}
