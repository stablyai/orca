import { editorModelRegistry } from '@/lib/editor/monaco/editor-model-registry'
import { useAppStore } from '@/store/index'
import { isKeptEditorBufferView } from '@/store/slices/editor/buffers/editor-buffer-kept'
import { editorBufferSiblingViewIds } from '@/store/slices/editor/buffers/editor-buffer-views'
import {
  disposeUnattachedMonacoModelsByPathPrefixes,
  getDiffViewerMonacoModelPathPrefixes,
  hasDiffViewerModelPaths
} from '../../diff/monaco-view/diff-monaco-model-disposal'
import {
  hasEditorFrameFlush,
  hasPendingEditorBufferChange
} from '../../save/flush/editor-pending-flush'
import { getEditorModelOwnerKey } from '../identity/editor-model-owner'
import { toEditorModelUriWith } from '../identity/editor-model-uri-core'

/**
 * Releases clean, unattached Monaco models when a hidden worktree editor parks.
 * Preserves editorViewStateCache/diffViewStateCache and never disposes dirty, draft,
 * kept, untitled, or still-attached models.
 */
export function disposeParkedEditorModels(fileId: string): void {
  const registry = editorModelRegistry.get()
  if (!registry) {
    return
  }
  const state = useAppStore.getState()
  const file = state.openFiles.find((openFile) => openFile.id === fileId)
  if (!file) {
    return
  }
  if (hasEditorFrameFlush(state, fileId) || hasPendingEditorBufferChange(state, fileId)) {
    return
  }

  if (file.mode === 'edit') {
    const targetUri = toEditorModelUriWith(
      registry.Uri,
      file.filePath,
      getEditorModelOwnerKey(file, state)
    )
    const siblingIds = new Set(editorBufferSiblingViewIds(state, fileId))
    siblingIds.add(fileId)
    const hasProtectedOwner = state.openFiles.some((openFile) => {
      const sharesModel =
        siblingIds.has(openFile.id) ||
        (openFile.mode === 'edit' &&
          toEditorModelUriWith(
            registry.Uri,
            openFile.filePath,
            getEditorModelOwnerKey(openFile, state)
          ) === targetUri)
      if (!sharesModel) {
        return false
      }
      return (
        openFile.isDirty === true ||
        openFile.isUntitled === true ||
        state.editorDrafts[openFile.id] !== undefined ||
        isKeptEditorBufferView(state.editorBufferKept, openFile.id) ||
        hasEditorFrameFlush(state, openFile.id) ||
        hasPendingEditorBufferChange(state, openFile.id)
      )
    })
    if (!hasProtectedOwner) {
      const model = registry.editor.getModel(registry.Uri.parse(targetUri))
      // Preserve models with undo/redo history: Monaco's closed-model undo retention is size-bounded.
      if (
        model &&
        !model.isDisposed() &&
        !model.isAttachedToEditor() &&
        !model.canUndo() &&
        !model.canRedo()
      ) {
        model.dispose()
      }
    }
  }

  if (
    (file.mode === 'diff' || (file.mode === 'edit' && hasDiffViewerModelPaths(file.id))) &&
    !file.isDirty &&
    !file.isUntitled &&
    state.editorDrafts[file.id] === undefined
  ) {
    const { originalModelPathPrefix, modifiedModelPathPrefix } =
      getDiffViewerMonacoModelPathPrefixes(file.id)
    // Always release the read-only original/HEAD snapshot when unattached.
    disposeUnattachedMonacoModelsByPathPrefixes(registry, [originalModelPathPrefix])
    // Monaco does not keep closed-model undo for diff: URIs; keep modified models that hold undo/redo history.
    disposeUnattachedMonacoModelsByPathPrefixes(
      {
        Uri: registry.Uri,
        editor: {
          getModel: registry.editor.getModel.bind(registry.editor),
          getModels: () =>
            registry.editor
              .getModels()
              .filter((model) => !model.isDisposed() && !model.canUndo() && !model.canRedo())
        }
      },
      [modifiedModelPathPrefix]
    )
  }
}
