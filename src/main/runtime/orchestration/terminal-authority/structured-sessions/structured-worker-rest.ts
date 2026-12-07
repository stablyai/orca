// A held worker whose agent Orca stopped for inactivity is asleep, not exited. This is a worker-level
// reading only: the process verdict (observeStructuredSession) stays exit proof for close, release,
// teardown and stop, so no process reader changes.

import { agentSessionRestValid } from '../../../../../shared/agent-session/lifecycle/leases/agent-session-rested-at'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { RunningStructuredSession } from '../../addressing/session-lineage/structured-session-lineage'
import { structuredWorkerAddressable } from './structured-worker-custody'
import {
  holdStructuredWorker,
  resolveStructuredWorkerIdentityForSession,
  type StructuredWorkerHold
} from './structured-worker-authority'
import type { StructuredWorkerIdentity } from './structured-worker-identity'

type ProcessStatus = 'live' | 'exited' | 'unverifiable'

/** Cheapest first: the process verdict, then the rest marker in memory, and the custody row last. A
 *  missing database or row, or unreadable ownership, is not asleep. */
export function structuredWorkerAsleep(
  processStatus: ProcessStatus,
  running: RunningStructuredSession,
  handle: string,
  db: OrchestrationDb | null | undefined
): boolean {
  if (processStatus !== 'exited' || !agentSessionRestValid(running.record)) {
    return false
  }
  const row = db?.getWorkerTerminalResourceByHandle?.(handle)
  return !!row && structuredWorkerAddressable(db, running, row) === true
}

/** The same reading for a caller that already holds the worker: custody was judged by the hold, so
 *  only the row's presence is read again (a hold without a row answers ownership alone). */
export function heldStructuredWorkerAsleep(
  processStatus: ProcessStatus,
  hold: StructuredWorkerHold,
  db: OrchestrationDb | null | undefined
): boolean {
  return (
    processStatus === 'exited' &&
    hold.kind === 'held' &&
    agentSessionRestValid(hold.running.record) &&
    !!db?.getWorkerTerminalResourceByHandle?.(hold.identity.handle)
  )
}

/** For a caller that proved the process exited and holds only the worker's identity. */
export function structuredWorkerIdentityAsleep(
  identity: StructuredWorkerIdentity,
  db: OrchestrationDb | null | undefined
): boolean {
  return heldStructuredWorkerAsleep('exited', holdStructuredWorker(identity, db), db)
}

/** For a reader that holds only a session whose process it proved exited: asleep only when that
 *  session runs a structured worker Orca still holds. Any other chat is never asleep. */
export function structuredSessionWorkerAsleep(
  sessionId: string,
  db: OrchestrationDb | null | undefined
): boolean {
  const identity = resolveStructuredWorkerIdentityForSession(sessionId, db)
  return !!identity && structuredWorkerIdentityAsleep(identity, db)
}
