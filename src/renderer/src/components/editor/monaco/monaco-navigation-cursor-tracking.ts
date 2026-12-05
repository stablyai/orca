import type { editor } from 'monaco-editor'
import { useAppStore } from '@/store'
import { trackEditorNavigationPosition } from '@/store/slices/editor/navigation/editor-navigation-live-position'

export function createMonacoNavigationCursorTracking({
  editorInstance,
  worktreeId,
  fileId,
  filePath,
  viewStateId,
  passiveMirror
}: {
  editorInstance: editor.IStandaloneCodeEditor
  worktreeId?: string
  fileId: string
  filePath: string
  viewStateId?: string
  passiveMirror: boolean
}): {
  onCursorPositionChange: (
    position: { lineNumber: number; column: number },
    suppressed: boolean
  ) => void
  dispose: () => void
} | null {
  if (passiveMirror || !worktreeId) {
    return null
  }
  const livePosition = trackEditorNavigationPosition({
    worktreeId,
    fileId,
    viewStateId,
    path: filePath,
    position: editorInstance.getPosition() ?? { lineNumber: 1, column: 1 }
  })
  return {
    onCursorPositionChange: (position, suppressed) => {
      livePosition.update(position)
      if (!suppressed) {
        useAppStore.getState().updateEditorNavigationPosition(worktreeId, filePath, position)
      }
    },
    dispose: livePosition.dispose
  }
}
