import type { AppState } from '../../../types'
import type { OpenFile } from '../types/open-file'
import { closeEditorNavigationFile } from './editor-navigation-history'

export function withClosedEditorNavigation(
  state: AppState,
  closedFiles: readonly OpenFile[],
  remainingFiles: readonly OpenFile[]
): Pick<AppState, 'editorNavigationHistoryByWorktree'> {
  return {
    editorNavigationHistoryByWorktree: closeEditorNavigationFiles(
      state.editorNavigationHistoryByWorktree,
      closedFiles,
      remainingFiles
    )
  }
}
export function closeEditorNavigationFiles(
  history: AppState['editorNavigationHistoryByWorktree'],
  closedFiles: readonly OpenFile[],
  remainingFiles: readonly OpenFile[]
): AppState['editorNavigationHistoryByWorktree'] {
  let nextHistory = history
  const remainingIds = new Set(remainingFiles.map((file) => file.id))
  for (const file of closedFiles) {
    if (file.mode !== 'edit' || remainingIds.has(file.id)) {
      continue
    }
    const current = nextHistory[file.worktreeId]
    if (!current) {
      continue
    }
    const next = closeEditorNavigationFile(
      current,
      file.filePath,
      remainingFiles.some(
        (candidate) => candidate.worktreeId === file.worktreeId && candidate.mode === 'edit'
      )
    )
    if (next !== current) {
      nextHistory = { ...nextHistory, [file.worktreeId]: next }
    }
  }
  return nextHistory
}
