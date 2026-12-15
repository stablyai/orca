import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { isSameEditorFileOperationIdentity } from '@/lib/editor/file-operations/editor-file-operation-owner'
import { isEditorContentAtBaseline } from '../model-lifetime/buffer-text/editor-content-dirty-state'
import { replaceCleanReadEditorContent } from '../model-lifetime/buffer-text/editor-buffer-adapter'
import { getDiskBaselineSignature } from '../../../../../shared/file-write/disk-baseline-signature'
import type { FileContent } from '../loading/editor-panel-content-types'
import {
  editorModelSiblingTabs,
  isEditorModelDirty,
  setEditorDiskBaseline
} from '../save/queue/editor-save-disk-precondition'
import { setModelExternalMutation } from '../save/queue/editor-save-rebaseline'
import {
  notifyEditorFileCacheStale,
  notifyEditorFileCleanRead,
  type EditorFileCleanReadDetail
} from '../autosave/editor-autosave'

/** `tab` is the pre-load snapshot, so its baseline is the version the draft was typed over. */
function clearDraftUnlessWhitespaceOnly(
  state: AppState,
  tab: OpenFile,
  disk: FileContent,
  diskSignature: string
): void {
  const draft = state.editorDrafts[tab.id]
  if (
    draft !== undefined &&
    // Any disk change, even whitespace, outranks a preserved draft based on older bytes.
    tab.lastKnownDiskSignature === diskSignature &&
    tab.language === 'markdown' &&
    !isEditorContentAtBaseline(draft, disk, false) &&
    isEditorContentAtBaseline(draft, disk, true)
  ) {
    return
  }
  state.clearEditorDraft(tab.id)
}

export type CleanReadPanelRefs = {
  fileContentsRef: MutableRefObject<Record<string, FileContent>>
  fileLoadRetryAttemptsRef: MutableRefObject<Record<string, number>>
  fileReadGenerationRef: MutableRefObject<Record<string, number>>
  openFilesRef: MutableRefObject<OpenFile[]>
  outstandingFileReadsRef: MutableRefObject<Record<string, number>>
  setFileContents: Dispatch<SetStateAction<Record<string, FileContent>>>
}

// Clean loads advance baselines; dirty models keep their draft’s original base. Metadata failures must not turn a delivered load into an error.
export function stampCleanTabDiskBaseline(
  id: string,
  result: FileContent,
  utf8DiskSignature?: string,
  cleanReadGeneration?: number
): void {
  if (result.isBinary || result.loadError || result.csvPreview) {
    return
  }
  try {
    const state = useAppStore.getState()
    const loadedFile = state.openFiles.find((file) => file.id === id)
    if (!loadedFile) {
      return
    }
    const diskSignature = utf8DiskSignature ?? getDiskBaselineSignature(result.content)
    if (isEditorModelDirty(state, loadedFile)) {
      // Unsaved model text keeps its original baseline across joining views; differing disk reads indicate external changes.
      const modelBaseline = editorModelSiblingTabs(state, loadedFile).find(
        (tab) => tab.lastKnownDiskSignature !== undefined
      )?.lastKnownDiskSignature
      if (modelBaseline !== undefined) {
        setEditorDiskBaseline(state, id, modelBaseline)
        if (diskSignature !== modelBaseline) {
          setModelExternalMutation(state, id, 'changed')
        }
      }
      return
    }
    const moved = setEditorDiskBaseline(state, id, diskSignature)
    // Clean-model drafts are stale except Markdown trailing-whitespace differences against this exact disk version.
    clearDraftUnlessWhitespaceOnly(state, loadedFile, result, diskSignature)
    for (const tab of moved) {
      clearDraftUnlessWhitespaceOnly(state, tab, result, diskSignature)
      notifyEditorFileCacheStale(tab.id)
    }
    if (
      cleanReadGeneration !== undefined &&
      (loadedFile.mode === 'edit' || loadedFile.mode === 'markdown-preview')
    ) {
      notifyEditorFileCleanRead({
        fileId: id,
        operationIdentity: loadedFile,
        content: result,
        generation: cleanReadGeneration
      })
    }
  } catch (err) {
    console.warn('[editor] failed to stamp disk baseline', err)
  }
}

export function retireClosedOrReownedFileReadGenerations(
  previousOpenFiles: ReadonlyMap<string, OpenFile> | null,
  currentOpenFiles: ReadonlyMap<string, OpenFile>,
  panel: CleanReadPanelRefs
): void {
  // Conflict-review IDs can lack tabs; prune generations when their tab closes or changes owner.
  for (const fileId of Object.keys(panel.fileReadGenerationRef.current)) {
    const previous = previousOpenFiles?.get(fileId)
    const current = currentOpenFiles.get(fileId)
    if (previous && (!current || !isSameEditorFileOperationIdentity(previous, current))) {
      delete panel.fileReadGenerationRef.current[fileId]
      delete panel.outstandingFileReadsRef.current[fileId]
      delete panel.fileLoadRetryAttemptsRef.current[fileId]
    }
  }
}

export function applyCleanReadNotificationToPanel(
  detail: EditorFileCleanReadDetail,
  panel: CleanReadPanelRefs
): void {
  const { fileId, operationIdentity, content, generation } = detail
  if (
    typeof generation !== 'number' ||
    content.isBinary ||
    content.loadError ||
    content.csvPreview
  ) {
    return
  }
  const state = useAppStore.getState()
  const live = state.openFiles.find((candidate) => candidate.id === fileId)
  if (
    !live ||
    (live.mode !== 'edit' && live.mode !== 'markdown-preview') ||
    !isSameEditorFileOperationIdentity(operationIdentity, live) ||
    isEditorModelDirty(state, live)
  ) {
    return
  }
  const panelFile = panel.openFilesRef.current.find((candidate) => candidate.id === fileId)
  if (!panelFile || !isSameEditorFileOperationIdentity(panelFile, live)) {
    return
  }
  const currentGeneration = panel.fileReadGenerationRef.current[fileId]
  const outstandingGeneration = panel.outstandingFileReadsRef.current[fileId]
  if (
    (currentGeneration !== undefined && currentGeneration >= generation) ||
    (outstandingGeneration !== undefined && outstandingGeneration >= generation)
  ) {
    return
  }
  const hasOlderOutstandingRead =
    outstandingGeneration !== undefined && outstandingGeneration < generation
  const hasLoadedEntry = panel.fileContentsRef.current[fileId] !== undefined
  if (!hasOlderOutstandingRead && !hasLoadedEntry && currentGeneration === undefined) {
    return
  }
  panel.fileReadGenerationRef.current[fileId] = generation
  delete panel.fileLoadRetryAttemptsRef.current[fileId]
  const installWhenMissing =
    hasOlderOutstandingRead || (currentGeneration !== undefined && !hasLoadedEntry)
  panel.setFileContents((prev) =>
    replaceCleanReadEditorContent(prev, fileId, content, installWhenMissing)
  )
}
