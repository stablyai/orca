import type { OrchestrationDb } from '../../db/orchestration-db'
import { listServerLeases, readServerLease } from '../../db/federation/federation-lease-store'
import type { FederationLeaseProviders } from './federation-lease-providers'

/** A server judged suspect or lost is probed until it answers, work or not, so a host that came
 *  back is usable again instead of staying lost for want of a probe. */
export function addDoubtedServers(db: OrchestrationDb, servers: Map<string, string | null>): void {
  for (const lease of listServerLeases(db)) {
    if (
      (lease.state === 'suspect' || lease.state === 'lost') &&
      !servers.has(lease.environmentId)
    ) {
      servers.set(lease.environmentId, lease.environmentName)
    }
  }
}

/** Adds to `servers` the hosts without work that still need a probe: a pool member suspended or
 *  parked is written away at once (it is not dialled), never left live; one its pool no longer holds
 *  is dialled until it answers; a joined one with no lease yet, or one asked to be rechecked (a pod
 *  that reconnected), is probed now, before any work; and when `idleDue`, every live or away host,
 *  so one that went away is found and one that answers is seen. */
export function addQuietServers(
  db: OrchestrationDb,
  providers: Pick<FederationLeaseProviders, 'poolAwayIds' | 'joinedServerIds' | 'takeRechecks'>,
  servers: Map<string, string | null>,
  idleDue: boolean
): void {
  const poolAway = providers.poolAwayIds()
  for (const environmentId of providers.takeRechecks()) {
    if (!servers.has(environmentId)) {
      servers.set(environmentId, readServerLease(db, environmentId)?.environmentName ?? null)
    }
  }
  for (const environmentId of providers.joinedServerIds()) {
    if (!servers.has(environmentId) && !readServerLease(db, environmentId)) {
      servers.set(environmentId, null)
    }
  }
  for (const environmentId of poolAway) {
    const lease = readServerLease(db, environmentId)
    if (!servers.has(environmentId) && lease?.state !== 'away' && lease?.state !== 'left') {
      servers.set(environmentId, lease?.environmentName ?? null)
    }
  }
  for (const lease of listServerLeases(db)) {
    if (servers.has(lease.environmentId)) {
      continue
    }
    const returned =
      lease.state === 'away' &&
      lease.awayReason === 'pool_suspended' &&
      !poolAway.has(lease.environmentId)
    const idle = idleDue && (lease.state === 'live' || lease.state === 'away')
    if (returned || idle) {
      servers.set(lease.environmentId, lease.environmentName)
    }
  }
}
