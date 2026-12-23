import { useAppStore } from '@/store/index'
import {
  editorBufferIdOfView,
  editorBufferSiblingViewIds,
  isLastEditorBufferView
} from '@/store/slices/editor/buffers/editor-buffer-views'
import { discardEditorGenerations } from './editor-discard-epoch'
import { requestEditorSaveQuiesce } from '../../autosave/editor-autosave'
import { flushPendingEditorBuffer } from './editor-pending-flush'
import {
  isEditDroppedOnClose,
  markEditsDropped,
  unmarkDroppedEdits
} from './edits-dropped-on-close'
import {
  shouldDeleteUntouchedUntitledFile,
  untitledFileDeletionsSettled
} from '@/store/slices/editor/tabs/untitled-file-cleanup'
import { afterPendingEntityTabs } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { withTimeout } from '../../../../../../shared/concurrency/promise-timeout-fallback'

/** Discard only the last view’s unsaved record; return an autosave hold release for use after tab cleanup. */
export async function discardEditorBuffer(fileId: string): Promise<() => void> {
  let release = (): void => {}
  if (!isLastEditorBufferView(useAppStore.getState(), fileId)) {
    return release
  }
  // Fence pending edits before flushing so intentional discards stay silent.
  const before = useAppStore.getState()
  discardEditorGenerations(
    editorBufferIdOfView(before, fileId),
    editorBufferSiblingViewIds(before, fileId)
  )
  try {
    flushPendingEditorBuffer(useAppStore.getState(), fileId)
  } catch (error) {
    console.warn('Pending edit flush failed before discard', error)
  }
  const state = useAppStore.getState()
  state.markFileDirty(fileId, false)
  // Leftover drafts make closeFile retain never-saved untitled placeholders on disk.
  state.clearEditorDraft(fileId)
  try {
    release = await requestEditorSaveQuiesce({ fileId, discard: true })
  } catch (error) {
    console.warn('Autosave settle failed before discard', error)
  }
  return release
}

/** "Don't Save": drop unsaved edits, let saves already writing finish, then close the tab. */
export async function discardEditorFileChangesAndClose(
  fileId: string,
  tabId?: string
): Promise<void> {
  const release = await discardEditorBuffer(fileId)
  try {
    if (tabId) {
      useAppStore.getState().closeUnifiedTab(tabId, { discardUnsavedDraft: true })
    } else {
      useAppStore.getState().closeFile(fileId, { discardUnsavedDraft: true })
    }
  } finally {
    release()
  }
}

/** "Don't Save" for a closing window: nothing stores the text any more, but it stays until then. */
export function dropEditsOnClose(fileId: string): void {
  markEditsDropped(editorBufferSiblingViewIds(useAppStore.getState(), fileId))
  republishDrafts()
}

/** The window stays open: its unsaved text counts again. */
export function keepDroppedEdits(): void {
  if (unmarkDroppedEdits()) {
    republishDrafts()
  }
}

/** Session writers skip an unchanged map, but what they may store of it just changed. */
function republishDrafts(): void {
  useAppStore.setState((state) => ({ editorDrafts: { ...state.editorDrafts } }))
}

/** A never-saved file goes with its dropped text; every other tab stays for the next start. */
export async function closeUntitledFilesDroppedOnClose(deletionTimeoutMs: number): Promise<void> {
  const { openFiles, editorDrafts } = useAppStore.getState()
  const droppedFiles = openFiles.filter((file) => isEditDroppedOnClose(file.id))
  for (const file of droppedFiles) {
    if (
      // A quit cancelled meanwhile clears the marks.
      isEditDroppedOnClose(file.id) &&
      editorDrafts[file.id] !== undefined &&
      shouldDeleteUntouchedUntitledFile({ ...file, isDirty: false }, false)
    ) {
      await discardEditorFileChangesAndClose(file.id)
    }
  }
  // A deletion starts only once main's frame drops the tab.
  const tabsAnswered = droppedFiles.map(
    (file) => new Promise<void>((resolve) => afterPendingEntityTabs(null, file.id, resolve))
  )
  await withTimeout(
    Promise.all(tabsAnswered).then(untitledFileDeletionsSettled),
    deletionTimeoutMs,
    undefined
  )
}
