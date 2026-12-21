import { needsSavePromptOnClose } from '@/store/slices/editor/buffers/editor-buffer-close-rule'
import {
  editorCloseTarget,
  editorTabNeedsSavePrompt
} from '@/store/slices/editor/tabs/editor-tab-close-target'
import {
  ORCA_EDITOR_EXTERNAL_FILE_CHANGE_EVENT,
  ORCA_EDITOR_QUIESCE_FILE_SAVES_EVENT,
  ORCA_EDITOR_SAVE_AND_CLOSE_EVENT,
  ORCA_EDITOR_SAVE_FILE_EVENT,
  type EditorSaveAndCloseDetail,
  type EditorSaveFileDetail,
  type EditorSaveQuiesceDetail
} from './editor-autosave'
import { editorFileHoldKey, pathMutationHoldKeys } from './editor-autosave-holds'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { flushPendingEditorBuffer } from '../save/flush/editor-pending-flush'
import {
  autosaveSubscriberInputsEqual,
  getAutosaveSubscriberInputs
} from './editor-autosave-state-projections'
import { createEditorSaveQueue } from '../save/queue/editor-save-queue'
import type { AppStoreApi } from '../save/queue/editor-save-queue-contract'
import {
  EDITOR_NOT_UTF8_SAVE_MESSAGE,
  EDITOR_STALE_SAVE_MESSAGE
} from '../save/queue/editor-save-disk-precondition'
import { createEditorRestartSaveHandlers } from './editor-restart-save-handlers'
import { createEditorExternalChangeTabReset } from '../external-changes/editor-external-change-tab-reset'
import { hasEditorBytesDraft } from '../save/bytes/editor-bytes-documents'
import {
  ORCA_EDITOR_PREPARE_HOT_EXIT_EVENT,
  ORCA_EDITOR_SAVE_DIRTY_FILES_EVENT
} from '../../../../../shared/editor/saving/editor-save-events'
import { ORCA_RENDERER_SHUTDOWN_CHECKPOINT_ABORTED_EVENT } from '../../../../../shared/app-lifecycle/shutdown/renderer-shutdown-events'
import {
  ORCA_APP_RESTART_ABORTED_EVENT,
  ORCA_UPDATER_QUIT_AND_INSTALL_ABORTED_EVENT
} from '../../../../../shared/updater/updater-renderer-events'

const NOT_SAVED_MESSAGE = "The file wasn't saved. Try saving again."
// Hot-exit prep clears scheduled autosaves; re-arm them when the restart or reload is abandoned.
const HOT_EXIT_ABORT_EVENTS = [
  ORCA_APP_RESTART_ABORTED_EVENT,
  ORCA_UPDATER_QUIT_AND_INSTALL_ABORTED_EVENT,
  ORCA_RENDERER_SHUTDOWN_CHECKPOINT_ABORTED_EVENT
]

export function attachEditorAutosaveController(store: AppStoreApi): () => void {
  const saveQueue = createEditorSaveQueue(store)
  const { queueSave, settleFileSaves, holdAutoSave, syncAutoSave } = saveQueue

  const { handleSaveDirtyFiles, handlePrepareHotExit } = createEditorRestartSaveHandlers({
    store,
    queueSave,
    settleFileSaves
  })

  const handleExternalFileChange = createEditorExternalChangeTabReset(store)

  const handleSaveAndClose = async (event: Event): Promise<void> => {
    if (!(event instanceof CustomEvent)) {
      return
    }
    const { fileId, tabId, onNotClosed }: EditorSaveAndCloseDetail = event.detail
    const file = store.getState().openFiles.find((openFile) => openFile.id === fileId)
    if (!file) {
      return
    }

    flushPendingEditorBuffer(store.getState(), file.id)
    const draft = store.getState().editorDrafts[fileId]
    // Bytes custom editors keep their edits outside editorDrafts; the queue writes those.
    if (draft !== undefined || hasEditorBytesDraft(fileId)) {
      try {
        // Close only after a written result so refusals retain the tab and edits.
        const result = await queueSave(file, draft ?? '')
        if (result !== 'written') {
          onNotClosed?.(result === 'failed' ? 'not-saved' : result)
          return
        }
        // The save dialog closes before the host replies. A later edit still needs a decision.
        const current = store.getState()
        const tab = tabId ? editorCloseTarget(current, tabId).tab : undefined
        if (
          tab ? editorTabNeedsSavePrompt(current, tab) : needsSavePromptOnClose(current, fileId)
        ) {
          onNotClosed?.('edited')
          return
        }
      } catch {
        onNotClosed?.('not-saved')
        return
      }
    }
    if (tabId) {
      store.getState().closeUnifiedTab(tabId)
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

      const trigger = detail.overwrite ? 'overwrite' : detail.convertToUtf8 ? 'convert' : 'user'
      const result = await queueSave(file, content ?? '', trigger)
      if (result !== 'written') {
        detail.reject(
          result === 'blocked-stale'
            ? EDITOR_STALE_SAVE_MESSAGE
            : result === 'not-utf8'
              ? EDITOR_NOT_UTF8_SAVE_MESSAGE
              : NOT_SAVED_MESSAGE
        )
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
    try {
      const state = store.getState()
      let matchingFiles: OpenFile[]
      const discard = 'fileId' in detail && detail.discard === true
      if ('fileId' in detail) {
        matchingFiles = state.openFiles.filter((file) => file.id === detail.fileId)
        // Views can republish discarded text while writes drain; keep autosave held until cleanup finishes.
        if (discard) {
          release = holdAutoSave(new Set(matchingFiles.map((f) => editorFileHoldKey(state, f))))
        }
      } else {
        // Hold all workspace views during Git discard; older-host compare fallback cannot reject a write that read just before Git changed disk.
        const keys = pathMutationHoldKeys(state, detail)
        release = holdAutoSave(keys)
        matchingFiles = state.openFiles.filter((file) => keys.has(editorFileHoldKey(state, file)))
      }
      await Promise.all(matchingFiles.map((file) => settleFileSaves(file.id, !discard)))
    } catch (error) {
      // Settle failures must reject discard and release its hold rather than strand it.
      release?.()
      detail.reject?.(error instanceof Error ? error.message : String(error))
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

  window.addEventListener(ORCA_EDITOR_SAVE_DIRTY_FILES_EVENT, handleSaveDirtyFiles as EventListener)
  window.addEventListener(ORCA_EDITOR_PREPARE_HOT_EXIT_EVENT, handlePrepareHotExit as EventListener)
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
    window.removeEventListener(
      ORCA_EDITOR_SAVE_DIRTY_FILES_EVENT,
      handleSaveDirtyFiles as EventListener
    )
    window.removeEventListener(
      ORCA_EDITOR_PREPARE_HOT_EXIT_EVENT,
      handlePrepareHotExit as EventListener
    )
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
