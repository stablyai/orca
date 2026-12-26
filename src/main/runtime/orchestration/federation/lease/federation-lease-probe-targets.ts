import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  readDispatchLease,
  readServerLease,
  type StoredDispatchLease
} from '../../db/federation/federation-lease-store'
import { listActiveLeasedDispatches } from '../../db/federation/leased-dispatch-facts'
import { forgetInactiveDispatchLeases } from './federation-lease-decisions'
import type { FederationLeaseProviders } from './federation-lease-providers'
import { addDoubtedServers } from './federation-lease-quiet-servers'

/** Settled for good here. A replaced one stays probed until its host reports the old copy settled,
 *  even on a server reported gone: a pod recreated on a kept volume would run the old copy again. */
function needsNoProbe(lease: StoredDispatchLease | null): boolean {
  return lease?.resolution?.kind === 'abandoned'
}

/** The servers running this Orca's work (by name), and the dispatches that put them there. */
export function serversWithWork(
  db: OrchestrationDb,
  providers: FederationLeaseProviders
): { servers: Map<string, string | null>; probed: Set<string> } {
  const work = listActiveLeasedDispatches(db)
  forgetInactiveDispatchLeases(db, new Set(work.map((facts) => facts.dispatchId)))
  const servers = new Map<string, string | null>()
  const probed = new Set<string>()
  for (const facts of work) {
    probed.add(facts.dispatchId)
    if (!needsNoProbe(readDispatchLease(db, facts.dispatchId))) {
      servers.set(facts.environmentId, facts.environmentName)
    }
  }
  for (const environmentId of providers.busyServerIds()) {
    if (!servers.has(environmentId)) {
      servers.set(environmentId, readServerLease(db, environmentId)?.environmentName ?? null)
    }
  }
  addDoubtedServers(db, servers)
  return { servers, probed }
}
