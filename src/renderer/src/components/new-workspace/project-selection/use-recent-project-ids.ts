import type { Worktree } from '../../../../../shared/worktree/types'
import { useShallow } from '@/store/shallow'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { NEW_WORKSPACE_PROJECT_GROUP_OPTION_PREFIX } from '@/lib/workspace/creation/new-workspace-project-options'

/** Use each project’s newest workspace creation as recency; it matches this picker’s action without separate persisted state. */
export function orderProjectIdsByRecency(worktrees: readonly Worktree[]): string[] {
  const newestByProject = new Map<string, number>()
  for (const worktree of worktrees) {
    const projectId = worktree.projectId
    if (projectId === undefined || projectId === '') {
      continue
    }
    const createdAt = worktree.createdAt ?? 0
    const seen = newestByProject.get(projectId)
    if (seen === undefined || createdAt > seen) {
      newestByProject.set(projectId, createdAt)
    }
  }
  return [...newestByProject.entries()]
    .sort((a, b) => b[1] - a[1])
    .flatMap(([projectId]) => [
      projectId,
      // Folder-group options carry a prefixed id, so both forms resolve.
      `${NEW_WORKSPACE_PROJECT_GROUP_OPTION_PREFIX}${projectId}`
    ])
}

export function useRecentProjectIds(): string[] {
  return useAppStoreFields(
    ['worktreesByRepo'],
    useShallow((state) =>
      orderProjectIdsByRecency(getIndexedAllWorktrees(selectWorktreesByRepo(state)))
    )
  )
}
