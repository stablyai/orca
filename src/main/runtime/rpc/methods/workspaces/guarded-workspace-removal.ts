import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { RpcContext } from '../../core'
import type { RuntimeWorktreeRecord } from '../../../../../shared/worktree/catalog/runtime-worktree-contracts'
import {
  markWorkspaceWorkerRemoval,
  withWorkspaceWorkerLifecycle
} from '../../../workspaces/lifecycle/workspace-worker-lifecycle'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { liveChildWorktreeIds } from './worktree-show-method'

export async function guardedWorkspaceRemoval<T>(
  context: RpcContext,
  selector: string,
  hostId: ExecutionHostId | undefined,
  force: boolean,
  remove: (target: RuntimeWorktreeRecord) => Promise<T>
): Promise<T> {
  const { runtime } = context
  const show = () => runtime.showManagedWorktree(selector, hostId, { matchFolders: true })
  const initial = await show()
  const release = await withWorkspaceWorkerLifecycle(runtime, initial.id, async () => {
    const parent = await show()
    if (
      parent.id !== initial.id ||
      parent.instanceId !== initial.instanceId ||
      parent.hostId !== initial.hostId
    ) {
      throw new Error('The workspace changed while preparing to remove it.')
    }
    if (!force) {
      const children = await liveChildWorktreeIds(context, parent)
      if (!children) {
        throw new Error(
          'Could not verify child worker activity. Use --force to remove the workspace anyway.'
        )
      }
      if (children.length) {
        throw new OrchestrationError(
          'invalid_argument',
          `Children may have live workers (${children.join(', ')}). Stop their workers or use --force to detach them.`
        )
      }
    }
    return markWorkspaceWorkerRemoval(runtime, parent.id)
  })
  try {
    return await remove(initial)
  } finally {
    release()
  }
}
