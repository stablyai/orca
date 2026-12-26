import type { WorkerTerminalResourceRow } from '../../../../../orchestration/terminal-authority/release/worker-terminal-ownership'
import type { WorkspaceRemovalPart } from '../../../../../workspaces/removal/workspace-removal-part'
import { parseWorkerTerminalHostScope } from '../../../../../../../shared/orchestration/workers/worker-terminal-host-scope'

/** This runtime reads only its own disk, so an SSH or WSL worker's worktree is never proven removed. */
export async function workerWorktreeProvenRemoved(
  removal: Pick<WorkspaceRemovalPart, 'isLocalWorktreeProvenRemoved'>,
  resource: Pick<WorkerTerminalResourceRow, 'worktree_id' | 'host_scope'>
): Promise<boolean> {
  return (
    resource.worktree_id !== null &&
    parseWorkerTerminalHostScope(resource.host_scope)?.kind === 'local' &&
    removal.isLocalWorktreeProvenRemoved(resource.worktree_id)
  )
}
