import type { FederationServerLease } from '../../../../../shared/orchestration/federation/federation-lease-contract'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  forgetDispatchLeases,
  listDispatchLeases,
  readDispatchLease,
  readServerLease,
  type StoredDispatchLease
} from '../../db/federation/federation-lease-store'
import {
  listActiveLeasedDispatches,
  remoteWorkUnfinishedHere
} from '../../db/federation/leased-dispatch-facts'
import { emptyServerLease } from './federation-server-lease-step'

/** Work still running on a server that nobody moved or abandoned: a host with any may not leave. */
export function unsettledWorkCount(db: OrchestrationDb, environmentId: string): number {
  return listActiveLeasedDispatches(db).filter((facts) => {
    const kind = readDispatchLease(db, facts.dispatchId)?.resolution?.kind
    return facts.environmentId === environmentId && (kind === undefined || kind === 'moving')
  }).length
}

/** expected: the host's next silence means away, once. Not expected ('back'): the owner rejoins it,
 *  ending an away period (and its time limit) or a leave; probes judge it from here on. */
export function awayMarkedLease(
  db: OrchestrationDb,
  environmentId: string,
  expected: boolean,
  nowIso: string
): FederationServerLease {
  const prev = readServerLease(db, environmentId) ?? emptyServerLease(environmentId)
  const back = !expected && (prev.state === 'away' || prev.state === 'left')
  return {
    ...prev,
    awayExpected: expected,
    ...(back ? { state: 'live', awaySince: null, awayReason: null, lastSeenAt: nowIso } : {})
  }
}

/** Work that settled or was removed needs no lease; a lost one on a server that never comes back
 *  stays active on this Orca, so it keeps its row until its consumer resolves it. */
export function forgetInactiveDispatchLeases(db: OrchestrationDb, active: ReadonlySet<string>) {
  forgetDispatchLeases(
    db,
    listDispatchLeases(db)
      .filter((lease) => !active.has(lease.dispatchId) && !lostUnresumed(db, lease))
      .map((lease) => lease.dispatchId)
  )
}

/** Kept though its host since reported the worker stopped, so a resume still finds it lost. */
function lostUnresumed(db: OrchestrationDb, lease: StoredDispatchLease): boolean {
  const kind = lease.resolution?.kind
  return (
    lease.state === 'lost' &&
    (kind === undefined || kind === 'moving') &&
    remoteWorkUnfinishedHere(db, lease.dispatchId)
  )
}
