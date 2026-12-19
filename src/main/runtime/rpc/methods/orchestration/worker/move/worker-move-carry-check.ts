import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { readWorkerResumeSession } from '../../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import { isStructuredWorkerHandle } from '../../../../../../../shared/orchestration/workers/structured-worker-handle'
import { splitWorktreeIdForFilesystem } from '../../../../../../../shared/worktree/id'
import { captureReportedWorkerResumeSession } from '../follow-up/worker-resume-session-capture'
import { captureStructuredWorkerResumeSession } from '../follow-up/worker-structured-resume-session'
import { whyWorktreeCannotBundle } from '../../../../../orchestration/workers/session-archive/session-archive-bundle'
import { recordedStartOption } from '../../../../../orchestration/workers/session-archive/worker-turn-archiving'

/**
 * What makes a worker's last turn impossible to archive, read before anything stops it: no git
 * worktree, no conversation its agent named, or a worktree that cannot be packed. The conversation
 * is captured first (hook rows for a terminal worker, the session record for a chat worker), so a
 * resting worker is judged as it is now.
 */
export async function whyTurnCannotMove(
  runtime: Pick<OrcaRuntimeService, 'getExactWorkerProviderSession'>,
  db: OrchestrationDb,
  dispatchId: string,
  basis: readonly string[] | null
): Promise<string | null> {
  const worker = db.getWorkerDispatch(dispatchId)
  const worktreePath = worker?.worktree_id
    ? splitWorktreeIdForFilesystem(worker.worktree_id)?.worktreePath
    : undefined
  if (!worker || !worktreePath) {
    return 'it runs in no git worktree, so there is no branch to carry'
  }
  const resource = db.getWorkerTerminalResourceByOwner(dispatchId)
  if (resource && isStructuredWorkerHandle(resource.terminal_handle)) {
    await captureStructuredWorkerResumeSession(db, resource)
  } else {
    captureReportedWorkerResumeSession(runtime, db, dispatchId)
  }
  const session = readWorkerResumeSession(db.getWorkerTerminalResourceByOwner(dispatchId))
  if (!session) {
    return 'its agent has not named a conversation Orca can carry (its status hooks never reported one)'
  }
  if (!session.providerSession.transcriptPath) {
    return 'its agent named no transcript for its conversation'
  }
  const unbundled = await whyWorktreeCannotBundle(
    worktreePath,
    recordedStartOption(worker.start_options, 'baseBranch'),
    basis
  )
  return unbundled ? `its worktree could not be archived (${unbundled})` : null
}
