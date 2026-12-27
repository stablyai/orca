import { getWorktreePathBasenameFromId } from '../../../../../shared/worktree/id'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { repoWorktreeHostScope } from '../../terminal-authority/release/terminal-less-worker-release'
import type { OrchestrationDb } from '../orchestration-db'

const startOption = (key: 'name' | 'on' | 'repo'): string =>
  `CASE WHEN json_valid(w.start_options) THEN json_extract(w.start_options, '$.${key}') END`

// The full state list names the partial index, so only live workers are read, never finished ones.
// `on` rows made their worktree on another server.
const EARLIER_SAME_NAME_STARTS_SQL = `
  SELECT w.dispatch_id, w.state, ${startOption('repo')} AS repo
    FROM worker_dispatches w INDEXED BY idx_worker_dispatches_recoverable
   WHERE w.state IN ('starting', 'ready', 'start_unknown', 'stopping', 'stop_unknown')
     AND w.state NOT IN ('stopping', 'stop_unknown')
     AND w.rowid < (SELECT rowid FROM worker_dispatches WHERE dispatch_id = ?)
     AND ${startOption('name')} = ?
     AND ${startOption('on')} IS NULL
   ORDER BY w.rowid DESC`

export type SameNameWorker = { dispatchId: string; state: string; name: string }

/** The latest unfinished worker started before this one with the same `--name` in the same repo. */
export async function findEarlierSameNameWorker(
  runtime: Pick<OrcaRuntimeService, 'showRepo'>,
  db: OrchestrationDb,
  start: { dispatchId: string; name: string | undefined; repoSelector: string }
): Promise<SameNameWorker | undefined> {
  if (!start.name) {
    return undefined
  }
  const rows = db.db.prepare(EARLIER_SAME_NAME_STARTS_SQL).all(start.dispatchId, start.name)
  if (rows.length === 0) {
    return undefined
  }
  const ownRepo = await runtime.showRepo(start.repoSelector)
  for (const row of rows) {
    if (typeof row.repo !== 'string') {
      continue
    }
    // Starts record the selector as typed, so two spellings of one repo compare only once resolved.
    const repo = await runtime.showRepo(row.repo).catch(() => undefined)
    if (repo?.id === ownRepo.id && repoWorktreeHostScope(repo) === repoWorktreeHostScope(ownRepo)) {
      return { dispatchId: String(row.dispatch_id), state: String(row.state), name: start.name }
    }
  }
  return undefined
}

export function formatSameNameWorkerWarning(earlier: SameNameWorker, worktreeId: string): string {
  const worktree = getWorktreePathBasenameFromId(worktreeId) ?? worktreeId
  return `Dispatch ${earlier.dispatchId} (${earlier.state}) was also started with --name ${earlier.name} in this repo and has not finished; this worker runs in worktree ${worktree}. If both do the same work, stop one.`
}
