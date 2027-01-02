import type { OrchestrationDb } from '../../db/orchestration-db'
import { archiveTurnAtFence } from '../session-archive/worker-turn-archiving'

/** A worker of this host rests at a turn fence: its turn is archived while `stillAtFence`. Detached from
 *  the report; archiving records its own failures and never rejects. */
export function archiveWorkerTurnAtFence(
  getDb: () => OrchestrationDb | null,
  dispatchId: string,
  stillAtFence: () => boolean
): void {
  void archiveTurnAtFence(getDb, dispatchId, stillAtFence).catch((error: unknown) =>
    console.warn('[orchestration] archiving a worker turn failed', dispatchId, error)
  )
}
