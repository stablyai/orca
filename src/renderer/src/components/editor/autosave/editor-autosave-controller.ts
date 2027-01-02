import {
  ORCA_EDITOR_EXTERNAL_FILE_CHANGE_EVENT,
  ORCA_EDITOR_QUIESCE_FILE_SAVES_EVENT,
  ORCA_EDITOR_SAVE_AND_CLOSE_EVENT,
  ORCA_EDITOR_SAVE_FILE_EVENT,
  type EditorSaveAndCloseDetail,
  type EditorSaveFileDetail,
  type EditorSaveQuiesceDetail
} from '@/lib/editor/autosave/editor-autosave'
import { subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { editorFileHoldKey, pathMutationHoldKeys, recordGitDiscard } from './editor-autosave-holds'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import {
  flushEditorViewsForSave,
  flushPendingEditorBuffer,
  subscribeToPendingEditorAutosaveChanges
} from '@/store/slices/editor/buffers/editor-pending-flush'
import { needsSavePromptOnClose } from '@/store/slices/editor/buffers/editor-buffer-close-rule'
import { editorCloseTarget } from '@/store/slices/editor/tabs/editor-tab-close-target'
import { editorContentIsReferenced } from '@/store/slices/editor/tabs/workspace-editor-files'
import { dropEditsOnClose } from '../save/flush/discard-editor-file-changes'
import {
  autosaveSubscriberInputsEqual,
  getAutosaveSubscriberInputs
} from './editor-autosave-state-projections'
import { createEditorSaveQueue } from '../save/queue/editor-save-queue'
import type { AppStoreApi } from '../save/queue/editor-save-queue-contract'
import { withEditorFileWriteLock } from '../save/queue/editor-file-write-lock'
import { editorSaveRefusalMessage } from '../save/queue/editor-save-disk-precondition'
import { createEditorRestartSaveHandlers } from './editor-restart-save-handlers'
import { createEditorExternalChangeTabReset } from '../external-changes/editor-external-change-tab-reset'
import { hasEditorBytesDraft } from '../save/bytes/editor-bytes-documents'
import {
  ORCA_EDITOR_CHECK_RESTART_LOSS_EVENT,
  ORCA_EDITOR_PREPARE_HOT_EXIT_EVENT,
  ORCA_EDITOR_SAVE_DIRTY_FILES_EVENT
} from '#shared/editor/saving/editor-save-events'
import { ORCA_RENDERER_SHUTDOWN_CHECKPOINT_ABORTED_EVENT } from '#shared/app-lifecycle/shutdown/renderer-shutdown-events'
import {
  ORCA_APP_RESTART_ABORTED_EVENT,
  ORCA_UPDATER_QUIT_AND_INSTALL_ABORTED_EVENT
} from '#shared/updater/updater-renderer-events'
import { errorMessage } from '#shared/errors/error-message'

// Hot-exit prep clears scheduled autosaves; re-arm them when the restart or reload is abandoned.
const HOT_EXIT_ABORT_EVENTS = [
  ORCA_APP_RESTART_ABORTED_EVENT,
  ORCA_UPDATER_QUIT_AND_INSTALL_ABORTED_EVENT,
  ORCA_RENDERER_SHUTDOWN_CHECKPOINT_ABORTED_EVENT
]

export function attachEditorAutosaveController(store: AppStoreApi): () => void {
  const saveQueue = createEditorSaveQueue(store)
  const { queueSave, settleFileSaves, holdAutoSave, syncAutoSave } = saveQueue

  const { handleSaveDirtyFiles, handlePrepareHotExit, handleCheckRestartLoss } =
    createEditorRestartSaveHandlers({ store, queueSave, settleFileSaves })

  const handleExternalFileChange = createEditorExternalChangeTabReset(store)

  /** Whether closing now would drop text typed while the save was being written. */
  const wasEditedDuringSave = async (fileId: string, tabId?: string): Promise<boolean> => {
    const flushed = await flushEditorViewsForSave(store.getState, fileId).catch(() => false)
    const state = store.getState()
    if (!tabId) {
      return !flushed || needsSavePromptOnClose(state, fileId)
    }
    const { tab } = editorCloseTarget(state, tabId)
    // Another tab still shows the file, so closing this one drops nothing.
    return (
      tab !== undefined &&
      !editorContentIsReferenced(state, tab.entityId, tab.id) &&
      (!flushed || needsSavePromptOnClose(state, tab.entityId))
    )
  }

  const handleSaveAndClose = async (event: Event): Promise<void> => {
    if (!(event instanceof CustomEvent)) {
      return
    }
    const { fileId, tabId, pinConfirmed, onNotClosed, onSavedOpen }: EditorSaveAndCloseDetail =
      event.detail
    const file = store.getState().openFiles.find((openFile) => openFile.id === fileId)
    if (!file) {
      return
    }

    flushPendingEditorBuffer(store.getState(), file.id)
    const draft = store.getState().editorDrafts[fileId]
    // Bytes custom editors keep their edits outside editorDrafts; the queue writes those.
    const hasEditsToSave = draft !== undefined || hasEditorBytesDraft(fileId)
    if (hasEditsToSave) {
      try {
        // Close only after a written result so refusals retain the tab and edits.
        const result = await queueSave(file, draft ?? '')
        if (result !== 'written') {
          onNotClosed?.(result === 'failed' ? 'not-saved' : result)
          return
        }
      } catch {
        onNotClosed?.('not-saved')
        return
      }
    } else if (onSavedOpen) {
      // The unsaved text is only on the host, so the file stays dirty here; don't ask again.
      dropEditsOnClose(fileId)
    }
    if (onSavedOpen) {
      onSavedOpen()
      return
    }
    if (hasEditsToSave && (await wasEditedDuringSave(fileId, tabId))) {
      onNotClosed?.('edited')
      return
    }
    if (tabId) {
      store.getState().closeUnifiedTab(tabId, { pinConfirmed })
    } else {
      store.getState().closeFile(fileId)
    }
  }

  const handleSaveFile = async (event: Event): Promise<void> => {
    const detail = (event as CustomEvent<EditorSaveFileDetail>).detail
    if (!detail) {
      return
    }

    try {
      detail.claim()
      const file = store.getState().openFiles.find((openFile) => openFile.id === detail.fileId)
      if (!file) {
        detail.resolve()
        return
      }
      if (file.pendingOwnerMigration === true) {
        detail.reject('This file is still restoring its workspace owner. Try saving again.')
        return
      }

      flushPendingEditorBuffer(store.getState(), file.id)

      const content = store.getState().editorDrafts[file.id] ?? detail.fallbackContent
      if (content === undefined && !hasEditorBytesDraft(file.id)) {
        detail.resolve()
        return
      }

      const trigger = detail.overwrite
        ? detail.convertToUtf8
          ? 'overwrite-convert'
          : 'overwrite'
        : detail.convertToUtf8
          ? 'convert'
          : detail.beforeStage
            ? 'stage'
            : 'user'
      const result = await queueSave(file, content ?? '', trigger)
      if (result !== 'written') {
        detail.reject(editorSaveRefusalMessage(result))
        return
      }
      detail.resolve()
    } catch (error) {
      // Why pass Errors whole: a plugin's denial must reach the toast with its reason.
      detail.reject(error instanceof Error ? error : String(error))
    }
  }

  const handleQuiesce = async (event: Event): Promise<void> => {
    const detail = (event as CustomEvent<EditorSaveQuiesceDetail>).detail
    if (!detail) {
      return
    }
    detail.claim()

    let release: (() => void) | undefined
    let sectionWrites: Promise<void>[] = []
    try {
      const state = store.getState()
      let matchingFiles: OpenFile[]
      const discard = 'fileId' in detail && detail.discard === true
      if ('fileId' in detail) {
        matchingFiles = state.openFiles.filter((file) => file.id === detail.fileId)
        // Views can republish discarded text while writes drain, and a moving file must not be written at its old path; hold autosave until the caller is done.
        if (discard || detail.hold) {
          release = holdAutoSave(new Set(matchingFiles.map((f) => editorFileHoldKey(state, f))))
        }
      } else {
        // Hold all workspace views during Git discard; older-host compare fallback cannot reject a write that read just before Git changed disk.
        const keys = pathMutationHoldKeys(state, detail)
        release = holdAutoSave(keys)
        recordGitDiscard(keys)
        // Combined diffs write outside the save queue, but take the same lock.
        sectionWrites = [...keys].map((key) => withEditorFileWriteLock(key, async () => {}))
        matchingFiles = state.openFiles.filter((file) => keys.has(editorFileHoldKey(state, file)))
      }
      await Promise.all([
        ...matchingFiles.map((file) => settleFileSaves(file.id, !discard)),
        ...sectionWrites
      ])
    } catch (error) {
      // Settle failures must reject discard and release its hold rather than strand it.
      release?.()
      detail.reject?.(errorMessage(error))
      return
    }
    if (release) {
      detail.onHold?.(release)
    }
    detail.resolve()
  }

  // Store writes are frequent; scan only when autosave inputs change.
  let previousAutosaveInputs = getAutosaveSubscriberInputs(store.getState())
  const unsubscribe = store.subscribe(() => {
    const nextAutosaveInputs = getAutosaveSubscriberInputs(store.getState())
    if (autosaveSubscriberInputsEqual(previousAutosaveInputs, nextAutosaveInputs)) {
      return
    }
    previousAutosaveInputs = nextAutosaveInputs
    syncAutoSave()
  })
  syncAutoSave()
  const unsubscribeRole = subscribeToBotChanges(syncAutoSave)
  const unsubscribePendingAutosave = subscribeToPendingEditorAutosaveChanges(syncAutoSave)

  window.addEventListener(ORCA_EDITOR_SAVE_DIRTY_FILES_EVENT, handleSaveDirtyFiles as EventListener)
  window.addEventListener(ORCA_EDITOR_PREPARE_HOT_EXIT_EVENT, handlePrepareHotExit as EventListener)
  window.addEventListener(ORCA_EDITOR_CHECK_RESTART_LOSS_EVENT, handleCheckRestartLoss)
  for (const event of HOT_EXIT_ABORT_EVENTS) {
    window.addEventListener(event, syncAutoSave)
  }
  window.addEventListener(ORCA_EDITOR_SAVE_AND_CLOSE_EVENT, handleSaveAndClose as EventListener)
  window.addEventListener(ORCA_EDITOR_SAVE_FILE_EVENT, handleSaveFile as EventListener)
  window.addEventListener(ORCA_EDITOR_QUIESCE_FILE_SAVES_EVENT, handleQuiesce as EventListener)
  window.addEventListener(
    ORCA_EDITOR_EXTERNAL_FILE_CHANGE_EVENT,
    handleExternalFileChange as EventListener
  )

  return () => {
    unsubscribe()
    unsubscribeRole()
    unsubscribePendingAutosave()
    window.removeEventListener(
      ORCA_EDITOR_SAVE_DIRTY_FILES_EVENT,
      handleSaveDirtyFiles as EventListener
    )
    window.removeEventListener(
      ORCA_EDITOR_PREPARE_HOT_EXIT_EVENT,
      handlePrepareHotExit as EventListener
    )
    window.removeEventListener(ORCA_EDITOR_CHECK_RESTART_LOSS_EVENT, handleCheckRestartLoss)
    for (const event of HOT_EXIT_ABORT_EVENTS) {
      window.removeEventListener(event, syncAutoSave)
    }
    window.removeEventListener(
      ORCA_EDITOR_SAVE_AND_CLOSE_EVENT,
      handleSaveAndClose as EventListener
    )
    window.removeEventListener(ORCA_EDITOR_SAVE_FILE_EVENT, handleSaveFile as EventListener)
    window.removeEventListener(ORCA_EDITOR_QUIESCE_FILE_SAVES_EVENT, handleQuiesce as EventListener)
    window.removeEventListener(
      ORCA_EDITOR_EXTERNAL_FILE_CHANGE_EVENT,
      handleExternalFileChange as EventListener
    )
    saveQueue.dispose()
  }
}
