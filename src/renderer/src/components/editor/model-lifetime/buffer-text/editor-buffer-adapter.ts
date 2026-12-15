import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import {
  editorModelRegistry,
  type EditorModelRegistryBridge
} from '@/lib/editor/monaco/editor-model-registry'
import { editorBufferSiblingViewIds } from '@/store/slices/editor/buffers/editor-buffer-views'
import {
  editorModelSiblingTabs,
  editorTabModelUri,
  isCodeViewTab
} from '../../save/queue/editor-save-disk-precondition'
import {
  getOpenFilesForExternalFileChange,
  type EditorPathMutationTarget
} from '../../autosave/editor-autosave'
import type { FileContent, FileContentPanelState } from '../../loading/editor-panel-content-types'
import { pruneClosedRecordEntries } from '../../loading/editor-panel-content-cache'
import { getModelText, replaceModelText } from './monaco-model-file-text'

/** Apply rich/notebook/CSV commits to hidden retained models as one undo step; visible code models follow their own content sync. */
export function applyEditorBufferText(
  state: AppState,
  file: OpenFile,
  text: string,
  bridge: EditorModelRegistryBridge = editorModelRegistry
): void {
  const registry = bridge.get()
  // Code-view commits already came from the model, so do not apply them twice.
  if (!registry || file.mode !== 'edit' || isCodeViewTab(state, file)) {
    return
  }
  const viewIds = new Set(editorBufferSiblingViewIds(state, file.id))
  const uris = new Set(
    state.openFiles
      .filter((view) => viewIds.has(view.id) && view.mode === 'edit')
      .map((view) => editorTabModelUri(state, view))
  )
  for (const uri of uris) {
    const model = registry.editor.getModel(registry.Uri.parse(uri))
    if (
      !model ||
      model.isDisposed() ||
      model.isAttachedToEditor() ||
      getModelText(model) === text
    ) {
      continue
    }
    // Bracket each commit as an independent undo step.
    model.pushStackElement()
    replaceModelText(model, text)
    model.pushStackElement()
  }
}

/** A save supplies complete text, never fresh metadata for a failed, binary or partial read. */
function savedEditorText(
  loaded: FileContent | undefined,
  content: string
): FileContent | undefined {
  if (!loaded || loaded.isBinary || loaded.loadError || loaded.csvPreview) {
    return undefined
  }
  if (loaded.content === content && loaded.isStale !== true) {
    return loaded
  }
  return loaded.isStale ? { ...loaded, content, isStale: undefined } : { ...loaded, content }
}

function withOrder(
  base: Record<string, number>,
  current: Record<string, number>,
  id: string,
  order: number | undefined
): Record<string, number> {
  if (order === undefined || current[id] === order) {
    return current
  }
  return { ...(current === base ? base : current), [id]: order }
}

export function markFileContentsStaleAtOrder(
  state: FileContentPanelState,
  fileIds: readonly string[],
  order?: number
): FileContentPanelState {
  let { byId, orderById } = state
  for (const id of fileIds) {
    const existing = byId[id]
    if (!existing || (order !== undefined && (orderById[id] ?? 0) >= order)) {
      continue
    }
    if (existing.isStale !== true) {
      byId =
        byId === state.byId
          ? { ...state.byId, [id]: { ...existing, isStale: true } }
          : { ...byId, [id]: { ...existing, isStale: true } }
    }
    orderById = withOrder(state.orderById, orderById, id, order)
  }
  return byId === state.byId && orderById === state.orderById ? state : { byId, orderById }
}

export function pruneClosedFileContentState(
  state: FileContentPanelState,
  allowed: ReadonlyMap<string, OpenFile>
): FileContentPanelState {
  const byId = pruneClosedRecordEntries(state.byId, allowed)
  const orderById = pruneClosedRecordEntries(state.orderById, allowed)
  return byId === state.byId && orderById === state.orderById ? state : { byId, orderById }
}

export function applySavedEditorTextToState(
  state: FileContentPanelState,
  recordViewIds: readonly string[],
  directFileIds: readonly string[],
  content: string,
  order: number | undefined
): FileContentPanelState {
  let { byId, orderById } = state
  const directSet = new Set(directFileIds)
  for (const id of new Set([...directFileIds, ...recordViewIds])) {
    if (order !== undefined && (orderById[id] ?? 0) >= order) {
      continue
    }
    const existing = byId[id]
    const nextEntry = directSet.has(id)
      ? (savedEditorText(existing, content) ?? { content, isBinary: false })
      : savedEditorText(existing, content)
    if (!nextEntry) {
      continue
    }
    if (nextEntry !== existing) {
      byId = byId === state.byId ? { ...state.byId } : byId
      byId[id] = nextEntry
    }
    orderById = withOrder(state.orderById, orderById, id, order)
  }
  return byId === state.byId && orderById === state.orderById ? state : { byId, orderById }
}

export function applyStaleSiblingToState(
  state: FileContentPanelState,
  fileId: string,
  savedContent: string | undefined,
  order: number | undefined
): FileContentPanelState {
  if (order !== undefined && (state.orderById[fileId] ?? 0) >= order) {
    return state
  }
  const byId = updateStaleEditorText(state.byId, fileId, savedContent)
  if (!(fileId in byId)) {
    if (!(fileId in state.byId) && !(fileId in state.orderById)) {
      return state
    }
    const { [fileId]: _drop, ...orderById } = state.orderById
    return { byId, orderById }
  }
  const orderById = withOrder(state.orderById, state.orderById, fileId, order)
  return byId === state.byId && orderById === state.orderById ? state : { byId, orderById }
}

/** Refresh a stale sibling without unmounting its editor when a successful save supplied its text. */
export function updateStaleEditorText(
  cache: Record<string, FileContent>,
  fileId: string,
  savedContent?: string
): Record<string, FileContent> {
  const loaded = cache[fileId]
  if (!loaded) {
    return cache
  }
  const saved = typeof savedContent === 'string' ? savedEditorText(loaded, savedContent) : undefined
  if (saved === loaded) {
    return cache
  }
  const next = { ...cache }
  if (saved) {
    next[fileId] = saved
  } else {
    delete next[fileId]
  }
  return next
}

/** Advance loaded disk text for sibling views after saves so dirty comparisons cannot use stale baselines to clear unsaved edits. */
export function withRecordDiskText(
  prev: Record<string, FileContent>,
  viewIds: readonly string[],
  savedViewId: string,
  content: string
): Record<string, FileContent> {
  let next = prev
  for (const viewId of viewIds) {
    if (viewId === savedViewId) {
      continue
    }
    const saved = savedEditorText(prev[viewId], content)
    if (saved && saved !== prev[viewId]) {
      next = next === prev ? { ...prev } : next
      next[viewId] = saved
    }
  }
  return next
}

/** Include views of the same record in other workspaces when reloading an externally changed path. */
export function externalChangeRecordViewIds(
  state: AppState | undefined,
  panelFiles: readonly OpenFile[],
  target: EditorPathMutationTarget
): Set<string> {
  const storeFiles = state?.openFiles ?? []
  const matched = getOpenFilesForExternalFileChange([...panelFiles, ...storeFiles], target)
  return new Set(
    matched.flatMap((file) =>
      state && storeFiles.some((tab) => tab.id === file.id)
        ? editorModelSiblingTabs(state, file).map((tab) => tab.id)
        : [file.id]
    )
  )
}
