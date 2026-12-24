import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { replaceRecordEntries } from '@/store/record-transitions/keyed-record-transitions'
import { selectWorktreesByRepo } from '../../../workspaces/catalog/workspace-record-fields'
import { worktreeListingRefusal } from './detected-worktree-refresh-admission'
import { getProjectHostSetupForRepoHost, toVisibleWorktrees } from './worktree-host-ownership'
import type { WorktreeSliceGet, WorktreeSliceSet } from './worktree-slice-types'

/**
 * Fills local projects this window has no rows for with the rows main last listed, so its workspace
 * shows before the scan answers. The rows stay `unverified` until a listing replaces them, and
 * `detectedWorktreesByRepo` stays unset, so nothing reads as checked.
 */
export async function showKnownLocalWorktrees(
  set: WorktreeSliceSet,
  get: WorktreeSliceGet
): Promise<void> {
  const { repos } = get()
  const listed = selectWorktreesByRepo(get())
  const repoIds = repos
    .filter((repo) => getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID && !listed[repo.id])
    .map((repo) => repo.id)
  if (repoIds.length === 0) {
    return
  }
  try {
    const known = await window.api.worktrees.listKnownLocal?.({ repoIds })
    if (!known?.length) {
      return
    }
    set((state) => {
      const worktreesByRepo = selectWorktreesByRepo(state)
      const entries: [string, Worktree[]][] = []
      for (const result of known) {
        const { repoId, repoKind } = result
        const refusal = worktreeListingRefusal(
          state,
          { status: 'admitted', executionHostId: LOCAL_EXECUTION_HOST_ID, repoKind, result },
          repoId,
          LOCAL_EXECUTION_HOST_ID,
          false
        )
        if (worktreesByRepo[repoId] || refusal) {
          continue
        }
        const setup = getProjectHostSetupForRepoHost(state, repoId, LOCAL_EXECUTION_HOST_ID)
        entries.push([
          repoId,
          toVisibleWorktrees(result, LOCAL_EXECUTION_HOST_ID, setup).map((worktree) => ({
            ...worktree,
            unverified: true
          }))
        ])
      }
      return entries.length === 0
        ? state
        : {
            worktreesByRepo: replaceRecordEntries(worktreesByRepo, entries),
            sortEpoch: state.sortEpoch + 1
          }
    })
  } catch (error) {
    console.warn('Known worktrees unavailable; waiting for the scan:', error)
  }
}
