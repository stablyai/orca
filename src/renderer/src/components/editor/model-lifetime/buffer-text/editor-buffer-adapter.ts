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
import type { DiffContent, FileContent } from '../../loading/editor-panel-content-types'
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
      .map((view) => editorTabModelUri(state, view, registry.Uri))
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
  return loaded.content === content && !loaded.keepReadFailed
    ? loaded
    : { ...loaded, content, keepReadFailed: undefined }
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

function withFailedKeepRead<T extends FileContent | DiffContent>(
  cache: Record<string, T>,
  fileId: string
): Record<string, T> {
  const loaded = cache[fileId]
  return loaded ? { ...cache, [fileId]: { ...loaded, keepReadFailed: true } } : cache
}

/** Keep supplies fresh disk text even for a shared view whose last read failed. */
export function withKeptEditorText(
  cache: Record<string, FileContent>,
  fileId: string,
  content: string | undefined
): Record<string, FileContent> {
  if (content === undefined) {
    return withFailedKeepRead(cache, fileId)
  }
  const loaded = cache[fileId]
  const entry = savedEditorText(loaded, content) ?? {
    content,
    isBinary: false,
    readOnly: loaded?.readOnly
  }
  return { ...cache, [fileId]: entry.isStale ? { ...entry, isStale: undefined } : entry }
}

export function withDiffDiskText(
  cache: Record<string, DiffContent>,
  fileId: string,
  content: string | undefined,
  reason: 'keep' | 'save'
): Record<string, DiffContent> {
  if (content === undefined) {
    return withFailedKeepRead(cache, fileId)
  }
  const existing = cache[fileId]
  if (existing?.kind !== 'text') {
    return cache
  }
  const text =
    reason === 'keep'
      ? { ...existing, keptDiskText: content }
      : { ...existing, modifiedContent: content, keptDiskText: undefined }
  return { ...cache, [fileId]: { ...text, keepReadFailed: undefined } }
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
