import type { OrchestrationDb } from '../db/orchestration-db'
import { listOpenHostJobs } from '../db/hosts/host-job-store'
import { listPoolMembers } from '../db/hosts/host-pool-store'
import { parkedPoolPods } from '../worker-join/pool-manager/parked-pool-pods'
import { deleteServerLease, readServerLease } from '../db/federation/federation-lease-store'
import { listJoinedWorkers } from '../worker-join/joined-worker-store'
import { isConnected } from '../worker-join/pool-manager/pool-pod-members'
import { isPoolManagerHost } from '../worker-join/pool-manager/pool-manager-hosts'
import { COORDINATOR_HOST_ID } from '../../../../shared/orchestration/hosts/host-registry-contract'

/** A runtime that may carry the liveness lease monitor (absent in builds without it). */
export type LivenessRuntime = {
  getOrchestrationDb(): OrchestrationDb
  getFederationLeases?: () => unknown
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** The registration and wake calls placement uses on the lease monitor, as this build has them. */
type LeaseHooks = {
  registerBusyServers?: (provider: () => ReadonlySet<string>) => void
  registerEvidenceScope?: (provider: () => ReadonlySet<string>) => void
  registerJoinedServers?: (provider: () => ReadonlySet<string>) => void
  registerAwayProvider?: (provider: () => ReadonlyMap<string, 'pool_suspended'>) => void
  ensure?: (now?: boolean) => void
}

/** A method of `owner` bound to it, when it has one by that name. */
function bound<T>(owner: unknown, name: string): ((arg: T) => void) | undefined {
  if (!isRecord(owner)) {
    return undefined
  }
  const fn = owner[name]
  return typeof fn === 'function' ? (arg: T) => void fn.call(owner, arg) : undefined
}

function leaseHooks(runtime: LivenessRuntime): LeaseHooks {
  const monitor = monitorOf(runtime)
  const providers = isRecord(monitor) ? monitor.providers : undefined
  const ensure = bound<boolean>(monitor, 'ensure')
  return {
    registerBusyServers: bound(providers, 'registerBusyServers'),
    registerEvidenceScope: bound(providers, 'registerEvidenceScope'),
    registerJoinedServers: bound(providers, 'registerJoinedServers'),
    registerAwayProvider: bound(monitor, 'registerAwayProvider'),
    ensure: ensure && ((now = false) => ensure(now))
  }
}

function monitorOf(runtime: LivenessRuntime): unknown {
  return typeof runtime.getFederationLeases === 'function' ? runtime.getFederationLeases() : null
}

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
  const hooks = leaseHooks(runtime)
  if (!hooks.registerBusyServers && !hooks.registerAwayProvider && !hooks.registerEvidenceScope) {
    return
  }
  hooked.add(runtime)
  const db = () => runtime.getOrchestrationDb()
  const busy = (): ReadonlySet<string> =>
    new Set(
      listOpenHostJobs(db())
        .map((job) => job.environmentId)
        .filter((environmentId) => environmentId !== COORDINATOR_HOST_ID)
    )
  const away = (): Map<string, 'pool_suspended'> =>
    new Map([...poolAwayIds(db())].map((id) => [id, 'pool_suspended' as const] as const))
  // Pool members are the servers the recipe's evidence (e.g. their pods) can speak for.
  const evidenceScope = (): ReadonlySet<string> =>
    new Set(listPoolMembers(db()).flatMap((member) => member.environmentId ?? []))
  hooks.registerBusyServers?.(busy)
  hooks.registerJoinedServers?.(() => joinedPoolPods(db()))
  hooks.registerAwayProvider?.(away)
  hooks.registerEvidenceScope?.(evidenceScope)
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
  const forget = bound<string>(monitorOf(runtime), 'forgetServer')
  if (forget) {
    forget(environmentId)
  } else {
    deleteServerLease(runtime.getOrchestrationDb(), environmentId)
  }
}

/** Liveness probes this host now (e.g. its pod reconnected, maybe recreated), so its lease's
 *  incarnation is current at once rather than at the next idle probe. */
export function recheckHostLease(runtime: LivenessRuntime, environmentId: string): void {
  const monitor = monitorOf(runtime)
  const recheck = bound<string>(isRecord(monitor) ? monitor.providers : undefined, 'recheck')
  if (recheck) {
    recheck(environmentId)
    leaseHooks(runtime).ensure?.(true)
  }
}

/** Starts liveness's probe loop now (e.g. a job just started on a server it was not watching). */
export function ensureHostLeases(runtime: LivenessRuntime): void {
  installHostLivenessHooks(runtime)
  leaseHooks(runtime).ensure?.()
}

/** A pool pod joined, or came back on its kept volume: liveness leases it now, not at its next idle
 *  check, so placement takes it like the pool's first pod. */
export function leaseJoinedPoolPods(runtime: LivenessRuntime): void {
  installHostLivenessHooks(runtime)
  const db = runtime.getOrchestrationDb()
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
    })
  ) {
    leaseHooks(runtime).ensure?.(true)
  }
}
