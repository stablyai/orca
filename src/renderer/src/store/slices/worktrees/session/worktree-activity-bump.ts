import type { WorktreeSlice } from '../worktree-slice-contract'
import { tryRuntimeTargetForWorktreeOwner } from '../listing/worktree-owner-target'
import type { WorktreeSliceGet, WorktreeSliceSet } from '../listing/worktree-slice-types'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../../../../shared/sidebar-list/feed/sidebar-inputs-switch'
import { getRepoIdFromWorktreeId } from '../../../../../../shared/worktree/id'
import { findKnownWorktreeById } from '../listing/detected-worktree-meta'
import { getIndexedWorktreesById } from '../listing/worktree-catalog-index'
import { stampWorkspaceActivity } from './workspace-activity-stamps'
import { selectWorktreesByRepo } from '../../../workspaces/catalog/workspace-record-fields'
import { getFolderWorkspaceActivityPersistence } from './folder-workspace-activity'
import { warnAmbiguousOwnerOnce } from '@/lib/workspace/ownership/ambiguous-owner-warning'
import { persistWorktreeMeta } from '../metadata/worktree-meta-persist'
import { isRuntimeSelectorNotFoundError } from '../listing/runtime-worktree-rpc-errors'

export function createBumpWorktreeActivity(
  set: WorktreeSliceSet,
  get: WorktreeSliceGet
): WorktreeSlice['bumpWorktreeActivity'] {
  return (worktreeId, options) => {
    // Switch point: the owning host writes Recent stamps; terminal start and exit are not events.
    if (ORCA_SIDEBAR_INPUTS_IS_MAIN) {
      return
    }
    const host = options?.localAgent ? 'local' : undefined
    const now = Date.now()
    const workspaceScope = parseWorkspaceKey(worktreeId)
    if (workspaceScope?.type === 'folder') {
      // FolderWorkspace owns folder metadata; worktreeMeta folder keys are write-only to folder listings (#10251).
      const folderWorkspaceId = workspaceScope.folderWorkspaceId
      let shouldPersist = false
      set((s) => {
        const stamps = stampWorkspaceActivity(
          s,
          worktreeId,
          now,
          host ? { hostId: host } : undefined
        )
        if (!stamps) {
          return s
        }
        shouldPersist = true
        return {
          ...stamps,
          // Why: active-workspace PTY events are click side-effects, so they must not reorder it.
          ...(host || s.activeWorktreeId !== worktreeId ? { sortEpoch: s.sortEpoch + 1 } : {})
        }
      })
      if (shouldPersist && host) {
        // Agent completions are already throttled. Keep their owner even if the selection changes.
        void get().updateFolderWorkspace(
          folderWorkspaceId,
          { lastActivityAt: now },
          { executionHostId: host }
        )
      } else if (shouldPersist) {
        getFolderWorkspaceActivityPersistence(get).record(folderWorkspaceId, now)
      }
      return
    }
    let shouldPersist = false
    set((s) => {
      const row = findKnownWorktreeById(s, worktreeId, host)
      if (!row) {
        return s
      }
      shouldPersist = true
      const stamps = stampWorkspaceActivity(s, worktreeId, now, host ? row : undefined)
      if (!stamps) {
        return s
      }
      // Why: unlisted checkouts are not sidebar rows, and active-worktree PTY side effects hold order (PR #209).
      const shouldBumpSortEpoch =
        (host || s.activeWorktreeId !== worktreeId) &&
        getIndexedWorktreesById(selectWorktreesByRepo(s), worktreeId).length > 0
      return {
        ...stamps,
        ...(shouldBumpSortEpoch ? { sortEpoch: s.sortEpoch + 1 } : {})
      }
    })

    if (!shouldPersist) {
      return
    }

    const ownerTarget = tryRuntimeTargetForWorktreeOwner(get(), worktreeId, host)
    if (!ownerTarget) {
      warnAmbiguousOwnerOnce(worktreeId, 'persist worktree activity timestamp')
      return
    }
    void persistWorktreeMeta(ownerTarget, worktreeId, {
      lastActivityAt: now
    }).catch((err) => {
      if (isRuntimeSelectorNotFoundError(err)) {
        return
      }
      console.error('Failed to persist worktree activity timestamp:', err)
      void get().fetchWorktrees(getRepoIdFromWorktreeId(worktreeId))
    })
  }
}
