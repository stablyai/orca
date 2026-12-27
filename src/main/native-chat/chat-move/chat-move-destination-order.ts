import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { WORKSPACE_DELETED_ERROR } from '../../runtime/workspaces/lifecycle/workspace-lifecycle-command'
import {
  runWorkspaceLifecycleCommand,
  workspaceLifecycleKey
} from '../../runtime/workspaces/lifecycle/workspace-lifecycle-commands'
import type { WorkspaceLifecycleQueue } from '../../runtime/workspaces/lifecycle/workspace-lifecycle-queue'
import { arriveUnlessRemoving } from '../../runtime/workspaces/lifecycle/workspace-arrival-fence'

/** Runs a move's commit in the destination's lifecycle order: a delete queued or running refuses
 *  it (null), and a delete sent later waits for it, so a chat never lands in a removed workspace.
 *  The arrival fence gives folder-row and worktree-row removal the same order, queue or not. */
export async function inDestinationLifecycleOrder<T>(
  queue: WorkspaceLifecycleQueue | null,
  destination: { executionHostId: ExecutionHostId; workspaceId: string },
  commit: () => Promise<T>
): Promise<T | null> {
  try {
    // 'wake' as restore uses it: a quick non-delete step on an existing workspace.
    return await runWorkspaceLifecycleCommand(
      queue,
      workspaceLifecycleKey(destination.executionHostId, destination.workspaceId),
      { kind: 'wake', run: () => arriveUnlessRemoving(destination.workspaceId, commit) }
    )
  } catch (error) {
    if (error instanceof Error && error.message === WORKSPACE_DELETED_ERROR) {
      return null
    }
    throw error
  }
}
