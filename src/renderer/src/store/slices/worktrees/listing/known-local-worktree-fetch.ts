import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { replaceRecordEntries } from '@/store/record-transitions/keyed-record-transitions'
import { selectWorktreesByRepo } from '../../../workspaces/catalog/workspace-record-fields'
import { getProjectHostSetupForRepoHost, toVisibleWorktrees } from './worktree-host-ownership'
import type { WorktreeSliceSet } from './worktree-slice-types'

/**
 * Fills projects this window has no rows for with the rows main last listed, so its workspace shows
 * before the scan answers. Rows only: `detectedWorktreesByRepo` stays unset, so nothing reads as checked.
 */
export async function showKnownLocalWorktrees(set: WorktreeSliceSet): Promise<void> {
  try {
    const known = await window.api.worktrees.listKnownLocal?.()
    if (!known?.length) {
      return
    }
    set((state) => {
      const worktreesByRepo = selectWorktreesByRepo(state)
      const registered = new Set(state.repos.map((repo) => repo.id))
      const entries = known.flatMap((result): [string, Worktree[]][] =>
        worktreesByRepo[result.repoId] || !registered.has(result.repoId)
          ? []
          : [
              [
                result.repoId,
                toVisibleWorktrees(
                  result,
                  LOCAL_EXECUTION_HOST_ID,
                  getProjectHostSetupForRepoHost(state, result.repoId, LOCAL_EXECUTION_HOST_ID)
                )
              ]
            ]
      )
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
