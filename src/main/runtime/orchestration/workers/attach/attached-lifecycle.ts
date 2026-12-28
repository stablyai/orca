import type { OrcaRuntimeService } from '../../../orca-runtime'
import { removeReviewerSnapshot } from './reviewer-snapshot'
import {
  clearAttachmentSnapshot,
  getWorkerAttachment,
  listSnapshotAttachments,
  listWorkerAttachments
} from '../../db/worker-dispatch/worker-attachment-store'
import type { WorkerAttachment } from '#shared/orchestration/workers/worker-attach-contract'
import { onWorkerSettled } from '../../db/worker-dispatch/worker-settle-observers'
import { WORKER_SETTLED_STATES } from '../../terminal-authority/release/worker-terminal-ownership'

let installed = false

/** Removes a reviewer's snapshot (clone, workspace, pinning ref) and forgets it. */
async function dropSnapshot(runtime: OrcaRuntimeService, a: WorkerAttachment): Promise<void> {
  if (!a.snapshotPath || !a.snapshotSourcePath || !a.snapshotRef || !a.snapshotCommit) {
    return
  }
  await removeReviewerSnapshot(runtime, {
    commit: a.snapshotCommit,
    path: a.snapshotPath,
    workspaceId: a.snapshotWorkspaceId ?? '',
    sourcePath: a.snapshotSourcePath,
    ref: a.snapshotRef
  })
  clearAttachmentSnapshot(runtime.parts.orchestration.getOrchestrationDb(), a.dispatchId)
}

/** At startup: snapshots of reviewers that ended while nothing observed it (their host went
 *  down with them) are removed, so pinning refs never keep objects alive forever. */
function sweepEndedReviewers(runtime: OrcaRuntimeService): void {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  for (const a of listSnapshotAttachments(db)) {
    const state = db.workerDispatches.getWorkerDispatch(a.dispatchId)?.state
    if (state === undefined || WORKER_SETTLED_STATES.includes(state)) {
      void dropSnapshot(runtime, a)
    }
  }
}

/**
 * Attached agents' lifecycle on the host that runs them (arch §10): when a worker ends, the agents
 * attached to it without --keep are stopped with it; when a reviewer ends, its snapshot worktree is
 * removed. A stop of the worker (worker-stop) already takes them through the helpers' stop path.
 */
export function installAttachedLifecycle(runtime: OrcaRuntimeService): void {
  if (installed) {
    return
  }
  installed = true
  sweepEndedReviewers(runtime)
  onWorkerSettled((dispatchId) => {
    const db = runtime.parts.orchestration.getOrchestrationDb()
    const own = getWorkerAttachment(db, dispatchId)
    if (own) {
      void dropSnapshot(runtime, own)
    }
    const attachments = listWorkerAttachments(db, dispatchId)
    // Kept agents stay open, so their held idle turns are decided now; the others once stopped.
    attachments
      .filter((a) => a.keep)
      .forEach((a) => runtime.parts.workers.decideAttachedRest(a.dispatchId))
    const running = attachments.filter((a) => {
      const state = db.workerDispatches.getWorkerDispatch(a.dispatchId)?.state
      return !a.keep && state !== undefined && !WORKER_SETTLED_STATES.includes(state)
    })
    if (running.length === 0) {
      return
    }
    void import('../../../rpc/methods/orchestration/worker/worker-stop').then(
      async ({ stopWorkerAndHelpers }) => {
        for (const attached of running) {
          await stopWorkerAndHelpers(runtime, attached.dispatchId, undefined).catch(
            (error: unknown) =>
              console.warn('[orchestration] stopping an attached agent failed', attached, error)
          )
          runtime.parts.workers.decideAttachedRest(attached.dispatchId)
        }
      }
    )
  })
}
