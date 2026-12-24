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
} from '../../save/queue/editor-code-view-tab'
import {
  getOpenFilesForExternalFileChange,
  type EditorPathMutationTarget
} from '../../autosave/editor-autosave'
import type { FileContent } from '../../loading/editor-panel-content-types'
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
  return loaded.content === content ? loaded : { ...loaded, content }
}

const CLEAN_CONTENT_FIELDS: Record<Exclude<keyof FileContent, 'isStale'>, true> = {
  mediaUrl: true,
  size: true,
  csvPreview: true,
  content: true,
  isBinary: true,
  isImage: true,
  mimeType: true,
  fileIdentity: true,
  terminalArtifactGrantId: true,
  readOnly: true,
  loadError: true,
  loadErrorCode: true,
  byteSource: true
}
const CLEAN_CONTENT_KEYS = Object.keys(
  CLEAN_CONTENT_FIELDS
) as (keyof typeof CLEAN_CONTENT_FIELDS)[]

function sameCleanFileContent(existing: FileContent, next: FileContent): boolean {
  return (
    existing === next ||
    (existing.isStale !== true && CLEAN_CONTENT_KEYS.every((key) => existing[key] === next[key]))
  )
}

/** Install a peer's accepted clean text result without rewriting identical cache entries. */
export function replaceCleanReadEditorContent(
  cache: Record<string, FileContent>,
  fileId: string,
  content: FileContent
): Record<string, FileContent> {
  if (content.isBinary || content.loadError || content.csvPreview) {
    return cache
  }
  const existing = cache[fileId]
  const fresh = content.isStale ? { ...content, isStale: undefined } : content
  if (existing && sameCleanFileContent(existing, fresh)) {
    return cache
  }
  return { ...cache, [fileId]: fresh }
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
  panelFiles: OpenFile[],
  target: EditorPathMutationTarget
): Set<string> {
  const storeFiles = state?.openFiles ?? []
  const ids = new Set<string>()
  const addMatches = (files: OpenFile[], inStore: boolean): void => {
    for (const file of getOpenFilesForExternalFileChange(files, target)) {
      if (ids.has(file.id)) {
        continue
      }
      if (state && (inStore || storeFiles.some((tab) => tab.id === file.id))) {
        for (const tab of editorModelSiblingTabs(state, file)) {
          ids.add(tab.id)
        }
      } else {
        ids.add(file.id)
      }
    }
  }
  if (storeFiles.length > 0) {
    addMatches(storeFiles, true)
  }
  if (panelFiles !== storeFiles && panelFiles.length > 0) {
    addMatches(panelFiles, false)
  }
  return ids
}
