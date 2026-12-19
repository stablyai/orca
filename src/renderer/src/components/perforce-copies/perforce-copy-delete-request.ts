import { useAppStore } from '@/store'
import { worktreeBelongsToHost } from '@/store/repos/repo-host-identity'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { blockRemovalForUnsavedFiles } from '../sidebar/workspace-actions/deletion/removal-unsaved-files'
import { getPerforceCopyName } from '../../../../shared/worktree/perforce-copy-worktree'
import type { PerforceCopyDeleteTarget } from './perforce-copy-target'

/**
 * True, with a toast, when a workspace of `copy` has unsaved editor text. Why: the copy dialog has no
 * unsaved-files consent, so that text must be saved or closed before the folder goes.
 */
export function blockCopyDeleteForUnsavedFiles(copy: PerforceCopyDeleteTarget): boolean {
  const state = useAppStore.getState()
  const worktrees = [
    ...(selectWorktreesByRepo(state)[copy.repoId] ?? []),
    ...(selectDetectedWorktreesByRepo(state)[copy.repoId]?.worktrees ?? [])
  ].filter(
    (worktree) =>
      worktreeBelongsToHost(worktree, copy.hostId) &&
      getPerforceCopyName(worktree.path, copy.sourcePath) === copy.copyName
  )
  const name = worktrees[0]?.displayName ?? copy.copyName
  return blockRemovalForUnsavedFiles(useAppStore.getState, worktrees, name)
}

/** Opens the copy's delete dialog unless the copy has unsaved editor text; returns whether it opened. */
export function requestPerforceCopyDelete(copy: PerforceCopyDeleteTarget): boolean {
  if (blockCopyDeleteForUnsavedFiles(copy)) {
    return false
  }
  useAppStore.getState().openModal('delete-perforce-copy', copy)
  return true
}
