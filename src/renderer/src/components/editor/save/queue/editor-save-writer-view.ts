import { editorSaveResourceKey } from '@/store/slices/editor/buffers/editor-buffer-identity'
import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { acquireEditorFileOperation } from '@/lib/editor/file-operations/editor-file-operation-owner'
import { captureEditorFileOperationForOwner } from '@/lib/editor/file-operations/editor-file-child-owner'
import { editorTabFileAccess } from '@/lib/files/access/local-file-access'
import type { AppStoreApi } from './editor-save-queue-contract'
import type { EditorSaveAcquisition, EditorSaveRequest } from './editor-save-slots'
import {
  editorBufferIdOfView,
  editorBufferSiblingViewIds
} from '@/store/slices/editor/buffers/editor-buffer-views'
import { isCodeViewTab } from '@/lib/editor/monaco/editor-code-view-tab'
import type { EditorSaveTrigger } from './editor-save-disk-precondition'
import { canAutoSaveOpenFile } from '@/lib/editor/autosave/editor-autosave'
import { captureEditorDiscardGeneration } from '../flush/editor-discard-epoch'
import { openFileIndex } from '@/store/slices/editor/tabs/workspace-editor-files'

function uniqueOpenFileById(files: readonly OpenFile[], id: string): OpenFile | undefined {
  const index = openFileIndex(files)
  return index.size === files.length ? index.get(id) : undefined
}

export function sameEditorSaveResource(state: AppState, source: OpenFile, view: OpenFile): boolean {
  const key = editorSaveResourceKey(source, state)
  return key !== null && key === editorSaveResourceKey(view, state)
}

function hasCurrentProvenance(state: AppState, file: OpenFile): boolean {
  if (!file.operationProvenance) {
    return true
  }
  try {
    captureEditorFileOperationForOwner(state, file, file.operationProvenance)
    return true
  } catch {
    return false
  }
}

/** False once the host this save was captured for reconnected or moved: the save can only be refused. */
export function isEditorSaveOwnerCurrent({ invocation }: EditorSaveRequest): boolean {
  try {
    if ('operation' in invocation) {
      invocation.operation.assertAuthorityCurrent()
    }
    return true
  } catch {
    return false
  }
}

export function isEditorWritableView(view: OpenFile): boolean {
  return view.readOnly !== true && view.csvPreviewOnly !== true
}

export function firstEditorSaveWriter(
  state: AppState,
  viewIds: readonly string[],
  trigger: EditorSaveTrigger,
  views: readonly OpenFile[] = state.openFiles
): OpenFile | null {
  // CSV previews and read-only views cannot serve as record writers.
  const mayWrite = (view: OpenFile): boolean =>
    trigger === 'autosave' ? canAutoSaveOpenFile(view) : isEditorWritableView(view)
  for (const viewId of viewIds) {
    const view = views.find((openFile) => openFile.id === viewId)
    if (view && mayWrite(view) && hasCurrentProvenance(state, view)) {
      return view
    }
  }
  return null
}

/** Explicit saves retain the asking view; autosave/restart choose a writable view with current ownership. */
export function editorSaveWriterView(
  state: AppState,
  fileId: string,
  trigger: EditorSaveTrigger
): OpenFile | null {
  const asked = state.openFiles.find((openFile) => openFile.id === fileId) ?? null
  if (trigger !== 'autosave' && trigger !== 'restart') {
    return asked
  }
  const writer = firstEditorSaveWriter(state, editorBufferSiblingViewIds(state, fileId), trigger)
  // Why: restart keeps the asking view so its owner error explains the refusal.
  return writer ?? (trigger === 'autosave' ? null : asked)
}

/** After the asking view closes, save through a surviving view of its original record. */
export function liveEditorSaveWriter(
  state: AppState,
  viewId: string,
  recordViewIds: readonly string[],
  trigger: EditorSaveTrigger,
  source: OpenFile
): OpenFile | null {
  const fast = uniqueOpenFileById(state.openFiles, viewId)
  if (fast && sameEditorSaveResource(state, source, fast)) {
    if (trigger === 'autosave' || trigger === 'restart') {
      if (
        (trigger === 'autosave' ? canAutoSaveOpenFile(fast) : isEditorWritableView(fast)) &&
        hasCurrentProvenance(state, fast)
      ) {
        return fast
      }
    } else if (isEditorWritableView(fast)) {
      return fast
    }
  }
  const entitled = state.openFiles.filter((file) => sameEditorSaveResource(state, source, file))
  if (trigger === 'autosave' || trigger === 'restart') {
    return firstEditorSaveWriter(state, [viewId, ...recordViewIds], trigger, entitled)
  }
  const asked = entitled.find((file) => file.id === viewId)
  return (
    (asked && isEditorWritableView(asked) ? asked : null) ??
    firstEditorSaveWriter(state, recordViewIds, trigger, entitled)
  )
}

export function captureEditorSave(
  store: AppStoreApi,
  file: OpenFile,
  trigger: EditorSaveTrigger
): EditorSaveAcquisition {
  try {
    if (file.csvPreviewOnly === true) {
      throw new Error('Large CSV previews are read-only.')
    }
    const writer = editorSaveWriterView(store.getState(), file.id, trigger) ?? file
    const operation = acquireEditorFileOperation(store.getState, writer)
    return { operation, access: editorTabFileAccess(store.getState(), operation.file) }
  } catch (error) {
    return { error }
  }
}

export function captureEditorSaveRequest(
  store: AppStoreApi,
  file: OpenFile,
  fallbackContent: string,
  trigger: EditorSaveTrigger
): EditorSaveRequest {
  const invocation = captureEditorSave(store, file, trigger)
  const captured = 'operation' in invocation ? invocation.operation.file : file
  const state = store.getState()
  const recordId = editorBufferIdOfView(state, captured.id)
  return {
    fileId: captured.id,
    fallbackContent,
    trigger,
    invocation,
    viewIds: editorBufferSiblingViewIds(state, captured.id),
    requestedDirty: state.openFiles.some((tab) => tab.id === captured.id && tab.isDirty),
    requestedRemote: Boolean(captured.runtimeEnvironmentId?.trim()),
    requestedFromCodeView: isCodeViewTab(state, captured),
    recordId,
    discardGeneration: captureEditorDiscardGeneration(recordId)
  }
}
