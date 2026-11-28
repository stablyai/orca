import { useAppStore } from '@/store/index'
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
  const ownerRuntimeEnvironmentId = useAppStore((s) =>
    runtimeEnvironmentIdOrLocalUnlessTwin(s, activeWorktreeId)
  )
  const toggleDir = useAppStore((s) => s.toggleDir)
  const openFile = useAppStore((s) => s.openFile)
  const makePreviewFilePermanent = useAppStore((s) => s.makePreviewFilePermanent)
  // Folder repos have no Git status; decorations stay empty for them.
  const showGitDecorations = !activeRepo || !isFolderRepo(activeRepo)
  const entries = useAppStore((s) =>
    activeWorktreeId && showGitDecorations
      ? (s.gitStatusByWorktree[activeWorktreeId] ?? NO_GIT_STATUS_ENTRIES)
      : NO_GIT_STATUS_ENTRIES
  )
  const closeFile = useAppStore((s) => s.closeFile)
  return {
    ownerRuntimeEnvironmentId,
    toggleDir,
    openFile,
    makePreviewFilePermanent,
    entries,
    closeFile
  }
}
