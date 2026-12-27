import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { Repo } from '#shared/repository/repo-types'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { useWorktreeGitStatusMaps } from '@/lib/source-control/paths/use-worktree-git-status-maps'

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
  const { statusByRelativePath, folderStatusByRelativePath } = useWorktreeGitStatusMaps(
    activeWorktreeId,
    showGitDecorations
  )
  const closeFile = appStoreActions.closeFile
  return {
    ownerRuntimeEnvironmentId,
    toggleDir,
    openFile,
    makePreviewFilePermanent,
    statusByRelativePath,
    folderStatusByRelativePath,
    closeFile
  }
}
