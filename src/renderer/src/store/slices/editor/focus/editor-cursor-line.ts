import type { EditorSlice } from '../types/editor-slice'
import type { AppStoreGet, AppStoreSet } from '../../../types'

export function createEditorCursorLine(
  set: AppStoreSet,
  _get: AppStoreGet
): Pick<EditorSlice, 'editorCursorLine' | 'setEditorCursorLine'> {
  return {
    editorCursorLine: {},
    setEditorCursorLine: (fileId, line) =>
      set((s) =>
        s.editorCursorLine[fileId] === line
          ? s
          : { editorCursorLine: { ...s.editorCursorLine, [fileId]: line } }
      )
  }
}
