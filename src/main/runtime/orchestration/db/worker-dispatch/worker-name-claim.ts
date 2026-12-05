import type Database from '../../../../sqlite/sync-database'
import { OrchestrationError } from '../../orchestration-error'

/** The worktree name a new-worktree start asks for, in the repo it creates it in. */
export type WorkerNameClaim = { name: string; repoId: string }

/** Refuses a second worker for a name whose earlier worker has not finished starting or working. */
export function refuseWorkerNameInUse(
  db: Database.Database,
  claim: WorkerNameClaim | undefined
): void {
  if (!claim) {
    return
  }
  const holder: unknown = db
    .prepare(
      `SELECT wd.dispatch_id, wd.state FROM worker_dispatches wd
       WHERE wd.state IN ('starting', 'ready', 'start_unknown')
         AND json_extract(wd.start_options, '$.name') = ?
         AND json_extract(wd.start_options, '$.repoId') = ?
         AND NOT EXISTS (
           SELECT 1 FROM dispatch_contexts dc
           WHERE dc.id = wd.dispatch_id AND dc.status IN ('completed', 'failed', 'circuit_broken')
         )
       LIMIT 1`
    )
    .get(claim.name, claim.repoId)
  if (!holder || typeof holder !== 'object' || !('dispatch_id' in holder) || !('state' in holder)) {
    return
  }
  throw new OrchestrationError(
    'worker_name_in_use',
    `${claim.name} already has worker ${String(holder.dispatch_id)} in ${String(holder.state)}; pass --allow-duplicate to start another. No effects were applied.`,
    {
      effectsApplied: false,
      name: claim.name,
      dispatchId: holder.dispatch_id,
      state: holder.state
    }
  )
}
