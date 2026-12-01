import type { WorkerChatPlacement } from '../../../../shared/orchestration/workers/worker-tab-placement'
import type { StructuredSessionSnapshotApplyOptions } from './snapshot-apply'

type ApplySnapshots = (options: StructuredSessionSnapshotApplyOptions) => void

/**
 * Main's worker-chat placement notices, held until the snapshot that first brings each chat in.
 * A census may be built before or after a chat publishes, so it uses the notices like any update
 * and drops only the ones that already outlived the previous census (their chat never published).
 */
export function createPendingWorkerChatPlacements() {
  const pending = new Map<string, WorkerChatPlacement>()
  let heldAtLastCensus: string[] = []
  const applyUpdate = (
    options: StructuredSessionSnapshotApplyOptions,
    applySnapshots: ApplySnapshots
  ): void => {
    if (!pending.size) {
      applySnapshots(options)
      return
    }
    const accepted: string[] = []
    applySnapshots({
      ...options,
      workerChatPlacements: pending,
      onAcceptedAgentSession: (worktreeId, sessionId) => {
        accepted.push(sessionId)
        options.onAcceptedAgentSession?.(worktreeId, sessionId)
      }
    })
    // Acceptance is reported before the chat's tab is placed, so consume only after the apply.
    for (const sessionId of accepted) {
      pending.delete(sessionId)
    }
  }
  return {
    hold: (notice: WorkerChatPlacement): void => {
      pending.set(notice.sessionId, notice)
    },
    applyUpdate,
    applyCensus: (
      options: StructuredSessionSnapshotApplyOptions,
      applySnapshots: ApplySnapshots
    ): void => {
      applyUpdate(options, applySnapshots)
      for (const sessionId of heldAtLastCensus) {
        pending.delete(sessionId)
      }
      heldAtLastCensus = [...pending.keys()]
    }
  }
}
