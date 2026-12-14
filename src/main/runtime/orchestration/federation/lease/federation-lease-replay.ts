import type {
  FederationDispatchLease,
  FederationLeaseEvent,
  FederationServerLease
} from '../../../../../shared/orchestration/federation/federation-lease-contract'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { readDispatchLease } from '../../db/federation/federation-lease-store'
import { listActiveLeasedDispatches } from '../../db/federation/leased-dispatch-facts'

/** What a subscriber that arrives late must still act on: work of away or suspect hosts nobody moved, lost or
 *  restarted work nobody resolved, and replaced work whose old copy still answers. */
export function replayLeaseEvents(
  db: OrchestrationDb,
  servers: readonly FederationServerLease[],
  dispatches: readonly FederationDispatchLease[]
): FederationLeaseEvent[] {
  const work = listActiveLeasedDispatches(db)
  const active = new Set(work.map((facts) => facts.dispatchId))
  const unresolved = (id: string) => readDispatchLease(db, id)?.resolution == null
  const events: FederationLeaseEvent[] = []
  for (const server of servers.filter((lease) => lease.wakeHolds.length > 0)) {
    events.push({
      kind: 'server_woke',
      lease: server,
      dispatchIds: server.wakeHolds.map((hold) => hold.dispatchId)
    })
  }
  for (const server of servers) {
    const dispatchIds = work
      .filter((f) => f.environmentId === server.environmentId && unresolved(f.dispatchId))
      .map((f) => f.dispatchId)
    if (dispatchIds.length === 0) {
      continue
    }
    if (server.state === 'away') {
      events.push({ kind: 'server_away', lease: server, dispatchIds })
    } else if (server.state === 'suspect') {
      events.push({ kind: 'server_suspect', lease: server, dispatchIds })
    }
  }
  for (const lease of dispatches.filter((d) => active.has(d.dispatchId))) {
    const waiting = lease.state === 'lost' || lease.state === 'restarted'
    if (lease.resolution === null && waiting) {
      events.push({ kind: lease.state === 'lost' ? 'dispatch_lost' : 'dispatch_restarted', lease })
    } else if (lease.resolution?.kind === 'replaced' && lease.state === 'live') {
      events.push({ kind: 'dispatch_zombie_seen', lease })
    }
  }
  return events
}
