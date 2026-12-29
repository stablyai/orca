import type { WorktreeDiffCommentsChange } from '#shared/worktree/metadata/worktree-diff-comments-change'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { sameJson } from '#shared/workspace-layout/persistence/workspace-layout-load-report'
import {
  findIndexedDetectedWorktrees,
  findIndexedWorktreeRows
} from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import type { AppState } from '../../types'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '../../workspaces/catalog/workspace-record-fields'
import { worktreeRowMatchesMetaHost } from '../worktrees/listing/worktree-meta-host-match'
import { createSavedWorkspaceFieldSync } from '../worktrees/metadata/saved-workspace-field-sync'

const diffCommentsSync = createSavedWorkspaceFieldSync()

export const trackWorkspaceDiffCommentsWrite = diffCommentsSync.trackWrite

export function adoptSavedWorkspaceDiffComments(
  setState: (update: (state: AppState) => AppState | Partial<AppState>) => void,
  { worktreeId, hostId, diffComments }: WorktreeDiffCommentsChange
): void {
  // The window that wrote the notes already shows them; its rows keep their identity.
  const areShown = (s: AppState): boolean =>
    [
      ...findIndexedWorktreeRows(
        selectWorktreesByRepo(s),
        getRepoIdFromWorktreeId(worktreeId),
        worktreeId
      ),
      ...findIndexedDetectedWorktrees(selectDetectedWorktreesByRepo(s), worktreeId)
    ].every(
      (row) =>
        !worktreeRowMatchesMetaHost(row, hostId) || sameJson(row.diffComments ?? [], diffComments)
    )
  diffCommentsSync.adopt(
    (update) => setState((s) => (areShown(s) ? s : update(s))),
    worktreeId,
    hostId,
    { diffComments }
  )
}
