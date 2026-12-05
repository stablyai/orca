import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type { WorkerTerminalResourceRow } from '../../../../../orchestration/terminal-authority/release/worker-terminal-ownership'
import type { WorkerTerminalReleaseRuntime } from '../../../../../orchestration/terminal-authority/release/worker-terminal-release-runtime'
import { exposeWorkerTerminalResource } from '../release/worker-terminal-resource-presentation'
import { projectFleetWorkerPage } from './worker-observation'

// The follow-up lineage, read apart from terminal custody: a follow-up reopened or started in a new
// process still continues this Dispatch. Bounded, so a corrupt cycle cannot run away.
const NEWEST_FOLLOW_UP_SQL = `WITH RECURSIVE chain(id, depth) AS (
    SELECT ?, 0
    UNION ALL
    SELECT f.id, chain.depth + 1 FROM dispatch_contexts f
    JOIN chain ON f.follow_up_of_dispatch_id = chain.id
    WHERE chain.depth < 256
  )
  SELECT id FROM chain WHERE depth > 0 ORDER BY depth DESC LIMIT 1`

/** The newest Dispatch that follows this one up, however many hops away; null when none does. */
export function newestFollowUpOf(db: OrchestrationDb, dispatchId: string): string | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT names exactly this column.
  const row = db.db.prepare(NEWEST_FOLLOW_UP_SQL).get(dispatchId) as { id: string } | undefined
  return row?.id ?? null
}

/** worker-show's fleet verdict and terminal; a handed-on Dispatch shows the shared row it last held, owned by its follow-up. */
export function projectWorkerShowCustody(
  runtime: WorkerTerminalReleaseRuntime,
  db: OrchestrationDb,
  dispatchId: string,
  owned: WorkerTerminalResourceRow | undefined
) {
  const fleet = projectFleetWorkerPage(runtime, db, dispatchId, { forShow: true })
  const handedOn = fleet?.durable.get(dispatchId)?.handedOn ?? null
  const shown = owned ?? (handedOn ? db.getWorkerTerminalResourceFormerlyOwnedBy(dispatchId) : null)
  return {
    // Why: the fleet verdict, so worker-show and worker-list cannot disagree.
    projection: fleet?.workers[0] ?? null,
    handedOnTo: handedOn?.toDispatchId ?? null,
    newestFollowUp: newestFollowUpOf(db, dispatchId),
    terminalResource: shown ? exposeWorkerTerminalResource(shown) : null
  }
}
