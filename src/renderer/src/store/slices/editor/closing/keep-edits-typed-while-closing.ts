import { resolveEditorModelOwner } from '@/lib/editor/monaco/editor-model-owner'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import type { AppState, AppStoreGet } from '../../../types'
import type { EditorBufferKeepRequest, KeptLateEditWorkspace } from '../buffers/editor-buffer-kept'
import { flushClosingEditorBuffers } from '../buffers/editor-pending-flush'
import { openFileIndex } from '../tabs/workspace-editor-files'
import { hasLocalDraft } from './edits-dropped-on-close'

/** Keeps text typed after a clean file's close was sent, so opening the file again restores it. */
export function keepEditsTypedWhileClosing(
  get: AppStoreGet,
  before: Pick<AppState, 'openFiles'>,
  fileIds: readonly string[]
): EditorBufferKeepRequest | undefined {
  flushClosingEditorBuffers(get(), fileIds)
  const state = get()
  const typed = new Map<string, KeptLateEditWorkspace>()
  for (const id of fileIds) {
    const file = openFileIndex(state.openFiles).get(id)
    if (
      openFileIndex(before.openFiles).get(id)?.isDirty === false &&
      file?.isDirty === true &&
      hasLocalDraft(state, id)
    ) {
      const host = parseExecutionHostId(resolveEditorModelOwner(file, state).hostId)
      typed.set(id, { worktreeId: file.worktreeId, hostId: host?.id ?? null })
    }
  }
  return typed.size > 0 ? { viewIds: new Set(typed.keys()), lateEditWorkspaces: typed } : undefined
}
