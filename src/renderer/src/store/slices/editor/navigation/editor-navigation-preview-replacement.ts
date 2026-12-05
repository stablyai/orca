import type { AppState } from '../../../types'
import type { OpenFile } from '../types/open-file'
import { removeEditorStateForReplacedPreview } from '../tabs/workspace-editor-item'
import { closeEditorNavigationFiles } from './editor-navigation-close-state'

export function replaceEditorPreviewWithNavigation(
  state: AppState,
  replacedPreview: OpenFile,
  replacement: OpenFile
) {
  const openFiles = state.openFiles.map((file) =>
    file.id === replacedPreview.id ? replacement : file
  )
  return {
    openFiles,
    ...removeEditorStateForReplacedPreview(state, replacedPreview, replacement.id),
    editorNavigationHistoryByWorktree: closeEditorNavigationFiles(
      state.editorNavigationHistoryByWorktree,
      [replacedPreview],
      openFiles
    )
  }
}
