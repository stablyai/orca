import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'
import type * as DeleteWorktreeFlowModule from '../../../sidebar/workspace-actions/deletion/delete-worktree-flow'

type ExpectedHostId = NonNullable<
  Parameters<typeof DeleteWorktreeFlowModule.runWorktreeDelete>[1]
>['expectedHostId']

/** The delete funnel loads on first use, so the Resource Manager shows without it. */
export function deleteResourceManagerWorktree(
  worktreeId: string,
  expectedHostId: ExpectedHostId
): void {
  loadChunkWithRetry(
    () => import('../../../sidebar/workspace-actions/deletion/delete-worktree-flow'),
    {
      reloadKey: 'delete-worktree-flow'
    }
  ).then(
    (flow) => flow.runWorktreeDelete(worktreeId, { expectedHostId }),
    (error: unknown) => console.error('[worktree-delete] failed to start delete:', error)
  )
}
