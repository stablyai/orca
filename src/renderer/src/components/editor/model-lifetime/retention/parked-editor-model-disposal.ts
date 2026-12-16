import { editorModelRegistry } from '@/lib/editor/monaco/editor-model-registry'
import { useAppStore } from '@/store/index'
import { editorBufferRouteEpochOf } from '@/store/slices/editor/buffers/editor-buffer-identity-cache'
import {
  firstOpenFileById,
  openFilesGroupedById,
  openFileIndex
} from '@/store/slices/editor/tabs/workspace-editor-files'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { AppState } from '@/store/types'
import { isKeptEditorBufferView } from '@/store/slices/editor/buffers/editor-buffer-kept'
import {
  editorBufferIdOfView,
  editorBufferSiblingViewIds
} from '@/store/slices/editor/buffers/editor-buffer-views'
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
import { toEditorModelUriWith, type EditorModelUriFactory } from '../identity/editor-model-uri-core'

type ModelOwners = {
  epoch: object
  bufferIds: AppState['editorBufferIdOf']
  Uri: EditorModelUriFactory
  next: number
  byUri: Map<string, OpenFile[]>
}

const modelOwners = new WeakMap<OpenFile[], ModelOwners>()

function hasProtectedOwner(
  state: AppState,
  target: OpenFile,
  targetUri: string,
  Uri: EditorModelUriFactory
): boolean {
  const fileId = target.id
  // The initial flush check already covers all views of the target buffer.
  const checkedBuffers = new Set([editorBufferIdOfView(state, fileId)])
  const protectedView = (file: OpenFile): boolean => {
    if (
      file.isDirty === true ||
      file.isUntitled === true ||
      state.editorDrafts[file.id] !== undefined ||
      isKeptEditorBufferView(state.editorBufferKept, file.id)
    ) {
      return true
    }
    const bufferId = editorBufferIdOfView(state, file.id)
    if (checkedBuffers.has(bufferId)) {
      return false
    }
    checkedBuffers.add(bufferId)
    return hasEditorFrameFlush(state, file.id) || hasPendingEditorBufferChange(state, file.id)
  }

  const files = openFileIndex(state.openFiles)
  const groups =
    files.size === state.openFiles.length ? undefined : openFilesGroupedById(state.openFiles)
  const siblings = new Set(editorBufferSiblingViewIds(state, fileId))
  siblings.add(fileId)
  for (const id of siblings) {
    const file = files.get(id)
    if (groups ? groups.get(id)?.some(protectedView) : file && protectedView(file)) {
      return true
    }
  }

  // Different buffer records can still alias the same Monaco URI. Only cache membership.
  const epoch = editorBufferRouteEpochOf(state)
  const bufferIds = state.editorBufferIdOf
  let owners = modelOwners.get(state.openFiles)
  if (!owners || owners.epoch !== epoch || owners.bufferIds !== bufferIds || owners.Uri !== Uri) {
    owners = { epoch, bufferIds, Uri, next: 0, byUri: new Map() }
    modelOwners.set(state.openFiles, owners)
  }
  const protectedAlias = (file: OpenFile): boolean => !siblings.has(file.id) && protectedView(file)
  if (owners.byUri.get(targetUri)?.some(protectedAlias)) {
    return true
  }

  // Stop at the first protected alias and resume indexing on the next lookup.
  while (owners.next < state.openFiles.length) {
    const file = state.openFiles[owners.next]
    if (file.mode !== 'edit') {
      owners.next++
      continue
    }
    const uri =
      file === target
        ? targetUri
        : toEditorModelUriWith(Uri, file.filePath, getEditorModelOwnerKey(file, state))
    const views = owners.byUri.get(uri)
    if (views) {
      views.push(file)
    } else {
      owners.byUri.set(uri, [file])
    }
    owners.next++
    if (uri === targetUri && protectedAlias(file)) {
      return true
    }
  }
  return false
}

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
  const file = firstOpenFileById(state.openFiles, fileId)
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
    const model = registry.editor.getModel(registry.Uri.parse(targetUri))
    // Preserve models with undo/redo history: Monaco's closed-model undo retention is size-bounded.
    if (
      model &&
      !model.isDisposed() &&
      !model.isAttachedToEditor() &&
      !model.canUndo() &&
      !model.canRedo() &&
      !hasProtectedOwner(state, file, targetUri, registry.Uri)
    ) {
      model.dispose()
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
