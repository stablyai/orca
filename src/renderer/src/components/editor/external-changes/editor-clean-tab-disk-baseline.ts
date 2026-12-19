import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { isSameEditorFileOperationIdentity } from '@/lib/editor/file-operations/editor-file-operation-owner'
import { isEditorContentAtBaseline } from '../model-lifetime/buffer-text/editor-content-dirty-state'
import { replaceCleanReadEditorContent } from '../model-lifetime/buffer-text/editor-buffer-adapter'
import { getDiskBaselineSignature } from '../../../../../shared/file-write/disk-baseline-signature'
import {
  nextEditorFileReadGeneration,
  type FileContent
} from '../loading/editor-panel-content-types'
import {
  editorModelSiblingTabs,
  isEditorModelDirty,
  setEditorDiskBaseline
} from '../save/queue/editor-save-disk-precondition'
import { setModelExternalMutation } from '../save/queue/editor-save-rebaseline'
import {
  notifyEditorFileCacheStale,
  notifyEditorFileCleanRead,
  type EditorFileCleanReadDetail,
  type EditorFileSavedDetail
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

function isCleanReadShareableTab(file: OpenFile): boolean {
  return (
    (file.mode === 'edit' || file.mode === 'markdown-preview') &&
    !(file.readOnly === true && file.liveTail === true)
  )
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
    if (cleanReadGeneration !== undefined && isCleanReadShareableTab(loadedFile)) {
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

const eventReadFenceGenerations = new WeakMap<Event, number>()

export function getEventReadFenceGeneration(event: Event): number {
  const existing = eventReadFenceGenerations.get(event)
  if (existing !== undefined) {
    return existing
  }
  const generation = nextEditorFileReadGeneration()
  eventReadFenceGenerations.set(event, generation)
  return generation
}

export function fenceSavedFileReadGenerations(
  fileIds: Iterable<string>,
  fenceGeneration: number,
  panel: CleanReadPanelRefs
): void {
  for (const fileId of fileIds) {
    const current = panel.fileReadGenerationRef.current[fileId]
    if (
      current !== undefined ||
      panel.fileContentsRef.current[fileId] !== undefined ||
      panel.outstandingFileReadsRef.current[fileId] !== undefined
    ) {
      panel.fileReadGenerationRef.current[fileId] = Math.max(current ?? 0, fenceGeneration)
    }
  }
}

export function updateSavedPreviewTabs(
  openFiles: OpenFile[],
  detail: EditorFileSavedDetail,
  saveFence: number,
  cleanReadPanel: CleanReadPanelRefs
): void {
  // Why the record's views: the saving view may have closed while its siblings' previews remain.
  const sources = new Set<string | undefined>([detail.fileId, ...(detail.recordViewIds ?? [])])
  const previewTabs = openFiles.filter(
    (openFile) =>
      openFile.mode === 'markdown-preview' && sources.has(openFile.markdownPreviewSourceFileId)
  )
  if (previewTabs.length === 0) {
    return
  }
  fenceSavedFileReadGenerations(
    previewTabs.map((tab) => tab.id),
    saveFence,
    cleanReadPanel
  )
  cleanReadPanel.setFileContents((prev) => {
    const next = { ...prev }
    for (const previewTab of previewTabs) {
      next[previewTab.id] = { content: detail.content, isBinary: false }
    }
    return next
  })
}

export function isEditorFileReadRequestCurrent(args: {
  id: string
  filePath: string
  worktreeId?: string
  relativePath?: string
  generation: number
  isMountedRef?: MutableRefObject<boolean>
  fileReadGenerationRef: MutableRefObject<Record<string, number>>
  requestedFile?: OpenFile
  requiredLive: boolean
  assertAcquisitionCurrent?: () => void
}): boolean {
  if (
    args.isMountedRef?.current === false ||
    args.fileReadGenerationRef.current[args.id] !== args.generation
  ) {
    return false
  }
  const live = useAppStore.getState().openFiles.find((file) => file.id === args.id)
  if (
    (args.requiredLive && !live) ||
    (live &&
      (live.filePath !== args.filePath ||
        (args.worktreeId !== undefined && live.worktreeId !== args.worktreeId) ||
        (args.relativePath !== undefined && live.relativePath !== args.relativePath))) ||
    (args.requestedFile && live && !isSameEditorFileOperationIdentity(args.requestedFile, live))
  ) {
    return false
  }
  try {
    args.assertAcquisitionCurrent?.()
    return true
  } catch {
    return false
  }
}

export function applyCleanReadNotificationToPanel(
  detail: EditorFileCleanReadDetail,
  panel: CleanReadPanelRefs
): void {
  const { fileId, operationIdentity, content, generation } = detail
  const currentGeneration = panel.fileReadGenerationRef.current[fileId]
  const outstandingGeneration = panel.outstandingFileReadsRef.current[fileId]
  if (
    typeof generation !== 'number' ||
    content.isBinary ||
    content.loadError ||
    content.csvPreview ||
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
  const state = useAppStore.getState()
  const live = state.openFiles.find((candidate) => candidate.id === fileId)
  if (
    !live ||
    !isCleanReadShareableTab(live) ||
    !isSameEditorFileOperationIdentity(operationIdentity, live) ||
    isEditorModelDirty(state, live)
  ) {
    return
  }
  const panelFile = panel.openFilesRef.current.find((candidate) => candidate.id === fileId)
  if (!panelFile || !isSameEditorFileOperationIdentity(panelFile, live)) {
    return
  }
  panel.fileReadGenerationRef.current[fileId] = generation
  delete panel.fileLoadRetryAttemptsRef.current[fileId]
  panel.setFileContents((prev) => replaceCleanReadEditorContent(prev, fileId, content))
}
