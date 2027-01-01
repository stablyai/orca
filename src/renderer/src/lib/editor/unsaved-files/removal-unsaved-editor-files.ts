import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import {
  editorBufferIdOfView,
  editorBufferSiblingViewIds,
  textKeepingSiblingViewIds
} from '@/store/slices/editor/buffers/editor-buffer-views'
import type { WorktreePurgeTarget } from '@/store/slices/worktrees/teardown/purge/worktree-purge-target'
import { worktreePurgeClosedFileIds } from '@/store/slices/worktrees/teardown/purge/worktree-purge-closed-files'
import { canAutoSaveOpenFile } from '@/lib/editor/autosave/editor-autosave'
import { flushClosingEditorBuffers } from '@/store/slices/editor/buffers/editor-pending-flush'
import { editorTabModelUri, isCodeViewTab } from '@/lib/editor/monaco/editor-code-view-tab'
import { editorModelRegistry } from '@/lib/editor/monaco/editor-model-registry'
import { getModelText } from '@/lib/editor/monaco/monaco-model-file-text'

/** Prompt once per writable dirty record only when every view of it is closing. */
export function lastViewUnsavedFiles(state: AppState, closedIds: ReadonlySet<string>): OpenFile[] {
  const seenRecords = new Set<string>()
  const result: OpenFile[] = []
  for (const file of state.openFiles ?? []) {
    const unsaved = file.isDirty || state.editorDrafts?.[file.id] !== undefined
    if (!closedIds.has(file.id) || !unsaved || !canAutoSaveOpenFile(file)) {
      continue
    }
    const recordId = editorBufferIdOfView(state, file.id)
    const viewIds = textKeepingSiblingViewIds(state, file.id)
    if (viewIds.every((id) => closedIds.has(id)) && !seenRecords.has(recordId)) {
      seenRecords.add(recordId)
      result.push(file)
    }
  }
  return result
}

export function unsavedTextViewIds(state: AppState, file: OpenFile): string[] {
  return [...new Set([file.id, ...editorBufferSiblingViewIds(state, file.id)])]
}

/** The freshest text of `file`: its mounted code model, else a draft a sharing view holds. */
export function currentUnsavedText(state: AppState, file: OpenFile): string | undefined {
  const registry = isCodeViewTab(state, file) ? editorModelRegistry.get() : null
  const model = registry
    ? registry.editor.getModel(registry.Uri.parse(editorTabModelUri(state, file, registry.Uri)))
    : undefined
  // Why attached only: a retained model can hold older text than a restored draft.
  if (model?.isAttachedToEditor()) {
    return getModelText(model)
  }
  return (
    unsavedTextViewIds(state, file)
      .map((id) => state.editorDrafts?.[id])
      .find((draft) => draft !== undefined) ?? (model ? getModelText(model) : undefined)
  )
}

/** Commits text every delayed view (rich Markdown, CSV, notebook pane) holds for these tabs. */
export function flushRemovalPendingEdits(state: AppState, fileIds: Iterable<string>): void {
  try {
    flushClosingEditorBuffers(state, fileIds)
  } catch (error) {
    // Why: a flush failing must not block the removal that asked.
    console.error('[editor] flushing pending edits before a removal failed', error)
  }
}

/** Unsaved files a removal of `targets` would close, after flushing their delayed views. */
export function collectRemovalUnsavedFiles(
  getState: () => AppState,
  targets: readonly WorktreePurgeTarget[]
): OpenFile[] {
  flushRemovalPendingEdits(getState(), worktreePurgeClosedFileIds(getState(), targets))
  const state = getState()
  return lastViewUnsavedFiles(state, worktreePurgeClosedFileIds(state, targets))
}
