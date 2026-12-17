import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { isEditorContentAtBaseline } from '../model-lifetime/buffer-text/editor-content-dirty-state'
import { getDiskBaselineSignature } from '../../../../../shared/file-write/disk-baseline-signature'
import type { FileContent } from '../loading/editor-panel-content-types'
import {
  editorModelSiblingTabs,
  isEditorModelDirty,
  setEditorDiskBaseline
} from '../save/queue/editor-save-disk-precondition'
import { setModelExternalMutation } from '../save/queue/editor-save-rebaseline'
import { notifyEditorFileCacheStale } from '../autosave/editor-autosave'
import { setEditorEncodingPreviewView } from '../save/queue/editor-encoding-preview-views'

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

// Clean loads advance baselines; dirty models keep their draft’s original base. Metadata failures must not turn a delivered load into an error.
export function stampCleanTabDiskBaseline(
  id: string,
  result: FileContent,
  utf8DiskSignature?: string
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
  } catch (err) {
    console.warn('[editor] failed to stamp disk baseline', err)
  }
}

/** A file load: legacy-encoded previews stay unsaveable and use the UTF-8 baseline that disk checks compare. */
export function stampLoadedFileDiskBaseline(id: string, result: FileContent): void {
  setEditorEncodingPreviewView(id, result.readOnlyEncoding !== undefined)
  stampCleanTabDiskBaseline(id, result, result.utf8DiskSignature)
}
