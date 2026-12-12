import type { HostLeaseState } from '../../../../shared/orchestration/hosts/host-registry-contract'

const LEASE_STATES: readonly HostLeaseState[] = ['live', 'suspect', 'away', 'left', 'lost']

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** An orchestration runtime that may carry the liveness lease monitor (absent in builds without it). */
export type LeaseSourceRuntime = {
  getOrchestrationDb(): unknown
  getFederationLeases?: () => unknown
}

/**
 * Each paired server's lease state, read live from the runtime's lease monitor when this build has
 * one; an empty map otherwise, so placement falls back to asking the host directly.
 */
export function readHostLeaseStates(runtime: LeaseSourceRuntime): Map<string, HostLeaseState> {
  return new Map([...readHostLeases(runtime)].map(([env, lease]) => [env, lease.state]))
}

export type HostLease = { state: HostLeaseState; hostIncarnation: string | null }

/** Each paired server's lease state and the host incarnation that last answered. */
export function readHostLeases(runtime: LeaseSourceRuntime): Map<string, HostLease> {
  const states = new Map<string, HostLease>()
  if (typeof runtime.getFederationLeases !== 'function') {
    return states
  }
  const monitor: unknown = runtime.getFederationLeases()
  if (!isRecord(monitor) || typeof monitor.list !== 'function') {
    return states
  }
  const list: unknown = monitor.list()
  const servers = isRecord(list) && Array.isArray(list.servers) ? list.servers : []
  for (const server of servers) {
    if (!isRecord(server) || typeof server.environmentId !== 'string') {
      continue
    }
    const state = LEASE_STATES.find((known) => known === server.state)
    if (state) {
      const incarnation = server.hostIncarnation
      states.set(server.environmentId, {
        state,
        hostIncarnation: typeof incarnation === 'string' ? incarnation : null
      })
    }
  }
  return states
}
