import type { OrchestrationDb } from '../db/orchestration-db'
import { listOpenHostJobs } from '../db/hosts/host-job-store'
import { listPoolMembers } from '../db/hosts/host-pool-store'
import { parkedPoolPods } from '../worker-join/pool-manager/parked-pool-pods'
import { deleteServerLease } from '../db/federation/federation-lease-store'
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
  registerAwayProvider?: (provider: () => ReadonlyMap<string, 'pool_suspended'>) => void
  ensure?: () => void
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
  const ensure = bound<void>(monitor, 'ensure')
  return {
    registerBusyServers: bound(providers, 'registerBusyServers'),
    registerEvidenceScope: bound(providers, 'registerEvidenceScope'),
    registerAwayProvider: bound(monitor, 'registerAwayProvider'),
    ensure: ensure && (() => ensure())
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
  // Suspended on purpose by its pool: not dialled, and never lost by its silence.
  const away = (): Map<string, 'pool_suspended'> =>
    new Map([
      ...listPoolMembers(db()).flatMap((member) =>
        member.environmentId && SLEEPING.has(member.state)
          ? [[member.environmentId, 'pool_suspended' as const] as const]
          : []
      ),
      ...[...parkedPoolPods()].map((id) => [id, 'pool_suspended' as const] as const)
    ])
  // Pool members are the servers the recipe's evidence (e.g. their pods) can speak for.
  const evidenceScope = (): ReadonlySet<string> =>
    new Set(listPoolMembers(db()).flatMap((member) => member.environmentId ?? []))
  hooks.registerBusyServers?.(busy)
  hooks.registerAwayProvider?.(away)
  hooks.registerEvidenceScope?.(evidenceScope)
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

/** Starts liveness's probe loop now (e.g. a job just started on a server it was not watching). */
export function ensureHostLeases(runtime: LivenessRuntime): void {
  installHostLivenessHooks(runtime)
  leaseHooks(runtime).ensure?.()
}
