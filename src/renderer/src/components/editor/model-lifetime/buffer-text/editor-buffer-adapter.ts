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

/** Pure ordered panel state update: older writes cannot undo newer ones and duplicate tickets are idempotent. */
export function applyOrderedFileContent(
  state: FileContentPanelState,
  fileId: string,
  content: FileContent,
  order: number,
  mode: 'replace' | 'fill-missing-or-stale' = 'replace'
): FileContentPanelState {
  const existing = state.byId[fileId]
  if (
    (mode === 'fill-missing-or-stale' && existing && existing.isStale !== true) ||
    (state.orderById[fileId] !== undefined && state.orderById[fileId] >= order)
  ) {
    return state
  }
  const fresh = content.isStale ? { ...content, isStale: undefined } : content
  return {
    byId: { ...state.byId, [fileId]: fresh },
    orderById: { ...state.orderById, [fileId]: order }
  }
}

export function markFileContentsStaleAtOrder(
  state: FileContentPanelState,
  fileIds: readonly string[],
  order?: number
): FileContentPanelState {
  let byId = state.byId
  let orderById = state.orderById
  for (const id of fileIds) {
    const existing = byId[id]
    if (!existing || (order !== undefined && (orderById[id] ?? 0) >= order)) {
      continue
    }
    if (existing.isStale !== true) {
      byId = byId === state.byId ? { ...state.byId } : byId
      byId[id] = { ...existing, isStale: true }
    }
    if (order !== undefined) {
      orderById = orderById === state.orderById ? { ...state.orderById } : orderById
      orderById[id] = order
    }
  }
  return byId === state.byId && orderById === state.orderById ? state : { byId, orderById }
}

export function pruneClosedFileContentState(
  state: FileContentPanelState,
  allowedKeys: ReadonlyMap<string, OpenFile>
): FileContentPanelState {
  const keys = Object.keys(state.byId)
  if (
    keys.every((key) => allowedKeys.has(key)) &&
    Object.keys(state.orderById).every((key) => allowedKeys.has(key))
  ) {
    return state
  }
  const byId: Record<string, FileContent> = {}
  const orderById: Record<string, number> = {}
  for (const key of keys) {
    if (allowedKeys.has(key)) {
      byId[key] = state.byId[key]
      orderById[key] = state.orderById[key] ?? 0
    }
  }
  return { byId, orderById }
}

export function applySavedEditorTextToState(
  state: FileContentPanelState,
  recordViewIds: readonly string[],
  directFileIds: readonly string[],
  content: string,
  order: number | undefined
): FileContentPanelState {
  let byId = state.byId
  let orderById = state.orderById
  const directSet = new Set(directFileIds)
  const canApply = (id: string): boolean => order === undefined || (orderById[id] ?? 0) < order
  for (const id of directSet) {
    if (!canApply(id)) {
      continue
    }
    byId = byId === state.byId ? { ...state.byId } : byId
    byId[id] = { content, isBinary: false }
    if (order !== undefined) {
      orderById = orderById === state.orderById ? { ...state.orderById } : orderById
      orderById[id] = order
    }
  }
  for (const id of recordViewIds) {
    if (directSet.has(id) || !canApply(id)) {
      continue
    }
    const saved = savedEditorText(byId[id], content)
    if (!saved) {
      continue
    }
    if (saved !== byId[id]) {
      byId = byId === state.byId ? { ...state.byId } : byId
      byId[id] = saved
    }
    if (order !== undefined) {
      orderById = orderById === state.orderById ? { ...state.orderById } : orderById
      orderById[id] = order
    }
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
  const nextById = updateStaleEditorText(state.byId, fileId, savedContent)
  if (!(fileId in nextById)) {
    if (!(fileId in state.byId) && !(fileId in state.orderById)) {
      return state
    }
    const orderById = { ...state.orderById }
    delete orderById[fileId]
    return { byId: nextById, orderById }
  }
  if (nextById === state.byId && order === undefined) {
    return state
  }
  return {
    byId: nextById,
    orderById: order !== undefined ? { ...state.orderById, [fileId]: order } : state.orderById
  }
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
