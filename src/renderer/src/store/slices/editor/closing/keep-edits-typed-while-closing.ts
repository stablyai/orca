import type { AppState, AppStoreGet } from '../../../types'
import type { EditorBufferKeepRequest } from '../buffers/editor-buffer-kept'
import { flushClosingEditorBuffers } from '../buffers/editor-pending-flush'
import { openFileIndex } from '../tabs/workspace-editor-files'

/** Keeps text typed after a clean file's close was sent, so opening the file again restores it. */
export function keepEditsTypedWhileClosing(
  get: AppStoreGet,
  before: Pick<AppState, 'openFiles'>,
  fileIds: readonly string[]
): EditorBufferKeepRequest | undefined {
  flushClosingEditorBuffers(get(), fileIds)
  const { openFiles, editorDrafts } = get()
  const typed = fileIds.filter(
    (id) =>
      openFileIndex(before.openFiles).get(id)?.isDirty === false &&
      openFileIndex(openFiles).get(id)?.isDirty === true &&
      editorDrafts[id] !== undefined
  )
  return typed.length > 0 ? { viewIds: new Set(typed) } : undefined
}
