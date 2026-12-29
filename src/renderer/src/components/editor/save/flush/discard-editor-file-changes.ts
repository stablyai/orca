import { editorTabWorkspace } from '@/store/slices/editor/tabs/workspace-editor-files'
import { canCloseMirroredEditorWithConsent } from '@/runtime/web-session-tabs-sync/closing/close-mirrored-editor-tab'
import { useAppStore } from '@/store/index'
import {
  editorBufferIdOfView,
  editorBufferSiblingViewIds,
  isLastEditorBufferView
} from '@/store/slices/editor/buffers/editor-buffer-views'
import { discardEditorGenerations } from './editor-discard-epoch'
import { requestEditorSaveQuiesce } from '@/lib/editor/autosave/editor-autosave'
import {
  flushClosingEditorBuffers,
  flushPendingEditorBuffer
} from '@/store/slices/editor/buffers/editor-pending-flush'
import {
  isEditDroppedOnClose,
  markEditsDropped,
  unmarkDroppedEdits
} from '@/store/slices/editor/closing/edits-dropped-on-close'
import {
  shouldDeleteUntouchedUntitledFile,
  untitledFileDeletionsSettled
} from '@/store/slices/editor/tabs/untitled-file-cleanup'
import { recoverStrandedEditorDrafts } from '../../model-lifetime/retention/stranded-editor-draft-recovery'
import { afterPendingEntityTabs } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { withTimeout } from '../../../../../../shared/concurrency/promise-timeout-fallback'
import type { PersistedOpenFile } from '../../../../../../shared/workspace-session/workspace-session-state-types'

// Text of untitled files closed ahead of the window: only main knows whether the close goes through.
let closedUntitledDrafts: PersistedOpenFile[] = []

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
  tabId?: string,
  pinConfirmed?: boolean
): Promise<void> {
  const state = useAppStore.getState()
  const workspaceId = tabId ? editorTabWorkspace(state.unifiedTabsByWorktree, tabId) : undefined
  if (!canCloseMirroredEditorWithConsent(state, fileId, tabId, workspaceId)) {
    return
  }
  const release = await discardEditorBuffer(fileId)
  try {
    if (tabId) {
      useAppStore.getState().closeUnifiedTab(tabId, { pinConfirmed, discardUnsavedDraft: true })
    } else {
      useAppStore.getState().closeFile(fileId, { discardUnsavedDraft: true })
    }
  } finally {
    release()
  }
}

/** "Don't Save" for a closing window: nothing stores the text any more, but it stays until then. */
export function dropEditsOnClose(fileId: string): void {
  // Text still waiting to serialize belongs to the answer; arriving later it would look like a new edit.
  flushClosingEditorBuffers(useAppStore.getState(), [fileId])
  markEditsDropped(editorBufferSiblingViewIds(useAppStore.getState(), fileId))
  republishDrafts()
}

/** The window stays open: its unsaved text counts again. */
export function keepDroppedEdits(): void {
  if (closedUntitledDrafts.length > 0) {
    const drafts = closedUntitledDrafts
    closedUntitledDrafts = []
    useAppStore.setState((state) => {
      const strandedEditorDrafts = { ...state.strandedEditorDrafts }
      for (const draft of drafts) {
        const stranded = strandedEditorDrafts[draft.worktreeId] ?? []
        strandedEditorDrafts[draft.worktreeId] = [...stranded, draft]
      }
      return { strandedEditorDrafts }
    })
    recoverStrandedEditorDrafts()
  }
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
  const droppedFiles = useAppStore
    .getState()
    .openFiles.filter((file) => isEditDroppedOnClose(file.id))
  for (const file of droppedFiles) {
    const dirtyDraftContent = useAppStore.getState().editorDrafts[file.id]
    if (
      // A quit cancelled meanwhile clears the marks.
      isEditDroppedOnClose(file.id) &&
      dirtyDraftContent !== undefined &&
      shouldDeleteUntouchedUntitledFile({ ...file, isDirty: false }, false)
    ) {
      const { filePath, relativePath, worktreeId, language, runtimeEnvironmentId } = file
      closedUntitledDrafts.push({
        filePath,
        relativePath,
        worktreeId,
        language,
        runtimeEnvironmentId,
        dirtyDraftContent
      })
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
