import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../../../../shared/repository/repo-kind'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'

// Why: a stable reference keeps the selector from re-rendering the pane when the active worktree has no status.
const NO_GIT_STATUS_ENTRIES: GitStatusEntry[] = []

/**
 * Store bindings the explorer pane composes; extracted so useFileExplorerTreePaneState stays within line limits.
 * Hook order matches the inline selectors it replaced.
 */
export function useFileExplorerPaneStoreBindings(
  activeWorktreeId: string | null,
  activeRepo: Repo | null
) {
  const ownerRuntimeEnvironmentId = useAppStoreFields(workspaceOwnerKeys, (s) =>
    runtimeEnvironmentIdOrLocalUnlessTwin(s, activeWorktreeId)
  )
  const toggleDir = appStoreActions.toggleDir
  const openFile = appStoreActions.openFile
  const makePreviewFilePermanent = appStoreActions.makePreviewFilePermanent
  const showGitDecorations = !activeRepo || !isFolderRepo(activeRepo)
  const entries = useAppStoreKey('gitStatusByWorktree', (gitStatusByWorktree) =>
    activeWorktreeId && showGitDecorations
      ? (gitStatusByWorktree[activeWorktreeId] ?? NO_GIT_STATUS_ENTRIES)
      : NO_GIT_STATUS_ENTRIES
  )
  const closeFile = appStoreActions.closeFile
  return {
    ownerRuntimeEnvironmentId,
    toggleDir,
    openFile,
    makePreviewFilePermanent,
    entries,
    closeFile
  }
}
