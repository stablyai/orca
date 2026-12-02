import {
  isKeptOpenWorkerTerminal,
  type KeptOpenWorkerTerminalReason
} from '../../terminal-authority/release/worker-terminal-ownership'
import type { OrchestrationDb } from '../orchestration-db'
import { resolveWorkerLineage } from '../dispatch-context/worker-follow-up-lineage'
import { retainTerminalResourceInTransaction } from './worker-terminal-retain'

/** A follow-up closing the leftover terminal it replaces: the keep-open that close took, for the follow-up to carry on. */
export function requestReplacedWorkerTerminalRelease(
  db: OrchestrationDb,
  dispatchId: string
): {
  requested: ReturnType<OrchestrationDb['requestWorkerTerminalRelease']>
  keptOpen?: KeptOpenWorkerTerminalReason
} {
  // Read with the request, no await between: a release the user asked for before it is not kept any more.
  const before = db.getWorkerTerminalResourceByOwner(dispatchId)
  const requested = db.requestWorkerTerminalRelease(dispatchId)
  const keptOpen =
    requested.disposition === 'requested' && before && isKeptOpenWorkerTerminal(before)
      ? before.retained_reason
      : undefined
  return keptOpen ? { requested, keptOpen } : { requested }
}

/** A follow-up reopened in a new terminal keeps the conversation's keep-open; an explicit release left nothing to inherit.
 *  `closedKeptOpen`: what this follow-up's own close of the replaced terminal took. The caller owns the transaction
 *  that created `resourceId`, so no auto-release window opens in between. */
export function inheritFollowUpKeepOpenInTransaction(
  database: OrchestrationDb,
  dispatchId: string,
  resourceId: string,
  closedKeptOpen?: KeptOpenWorkerTerminalReason
): void {
  const followUpOf = database.getDispatchContextById(dispatchId)?.follow_up_of_dispatch_id
  if (!followUpOf) {
    return
  }
  // Walk back only: the follow-up itself is the earlier Dispatch's successor.
  const earlier = resolveWorkerLineage(database, followUpOf, () => undefined)?.resource
  const reason =
    earlier && earlier.id !== resourceId && isKeptOpenWorkerTerminal(earlier)
      ? earlier.retained_reason
      : closedKeptOpen
  if (reason) {
    retainTerminalResourceInTransaction(
      database,
      resourceId,
      dispatchId,
      "ownership_state = 'owned' AND release_state = 'not_requested'",
      reason
    )
  }
}
