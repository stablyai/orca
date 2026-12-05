import type { AppState } from '../../../types'
import type { OpenFile } from '../types/open-file'
import type { OpenFileOptions } from '../types/editor-files-slice'
import { EMPTY_EDITOR_NAVIGATION_STACK, recordEditorNavigation } from './editor-navigation-history'
import { closeEditorNavigationFiles } from './editor-navigation-close-state'

export function withEditorNavigationOpen(
  state: AppState,
  file: Omit<OpenFile, 'id' | 'isDirty'>,
  options: OpenFileOptions | undefined,
  patch: Partial<AppState> | AppState,
  refused: boolean
): Partial<AppState> | AppState {
  if (refused) {
    return patch
  }
  const nextFiles = patch.openFiles ?? state.openFiles
  const nextIds = new Set(nextFiles.map((candidate) => candidate.id))
  let history = closeEditorNavigationFiles(
    state.editorNavigationHistoryByWorktree,
    state.openFiles.filter((candidate) => !nextIds.has(candidate.id)),
    nextFiles
  )

  if (file.mode === 'edit' && options?.skipEditorNavigationHistory !== true) {
    const current = history[file.worktreeId]
    const next = recordEditorNavigation(current ?? EMPTY_EDITOR_NAVIGATION_STACK, file.filePath, {
      lineNumber: 1,
      column: 1
    })
    history = { ...history, [file.worktreeId]: next }
  }

  return history === state.editorNavigationHistoryByWorktree
    ? patch
    : { ...patch, editorNavigationHistoryByWorktree: history }
}
