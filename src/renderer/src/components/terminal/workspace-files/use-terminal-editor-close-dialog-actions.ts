import {
  editorCloseTarget,
  editorTabNeedsSavePrompt
} from '@/store/slices/editor/tabs/editor-tab-close-target'
import { useCallback, useEffect } from 'react'
import { toast } from 'sonner'
import { useAppStore } from '../../../store/index'
import {
  ORCA_EDITOR_REQUEST_FILE_CLOSE_EVENT,
  ORCA_EDITOR_SAVE_AND_CLOSE_EVENT,
  type EditorRequestFileCloseDetail,
  type EditorSaveAndCloseDetail
} from '@/lib/editor/autosave/editor-autosave'
import {
  EDITOR_NOT_UTF8_SAVE_MESSAGE,
  EDITOR_STALE_SAVE_MESSAGE
} from '../../editor/save/queue/editor-save-disk-precondition'
import {
  discardEditorFileChangesAndClose,
  dropEditsOnClose
} from '../../editor/save/flush/discard-editor-file-changes'
import { translate } from '@/i18n/i18n'
import type { TerminalEditorCloseQueueController } from './use-terminal-editor-close-queue'

export type TerminalEditorCloseDialogActionsInput = Pick<
  TerminalEditorCloseQueueController,
  | 'queuedEditorCloseTabId'
  | 'isWindowClosePrompt'
  | 'cancelNativeWindowClose'
  | 'advanceEditorCloseQueue'
  | 'closedReactionsRef'
  | 'inFlightSaveFileIdRef'
  | 'isClosingRef'
  | 'pendingEditorCloseQueueRef'
  | 'queueEditorCloseRequests'
  | 'releaseCloseDialogGuardAfterDebounce'
  | 'saveDialogFileId'
  | 'setSaveDialogError'
  | 'setSaveDialogFileId'
  | 'settleQueuedClose'
  | 'waitForFileClosed'
  | 'windowCloseAfterDirtyRef'
>

async function awaitEditorSave(
  fileId: string,
  fileClosed: ReturnType<TerminalEditorCloseQueueController['waitForFileClosed']>,
  answered: Promise<boolean>,
  inFlightSaveFileIdRef: { current: string | null }
): Promise<boolean> {
  inFlightSaveFileIdRef.current = fileId
  try {
    // Why the race: a refused save keeps the tab open, so don't wait out the timeout for it.
    return await Promise.race([fileClosed.closed, answered])
  } finally {
    fileClosed.stopWaiting()
    if (inFlightSaveFileIdRef.current === fileId) {
      inFlightSaveFileIdRef.current = null
    }
  }
}

export function useTerminalEditorCloseDialogActions(
  controller: TerminalEditorCloseDialogActionsInput
) {
  const {
    advanceEditorCloseQueue,
    queuedEditorCloseTabId,
    isWindowClosePrompt,
    cancelNativeWindowClose,
    closedReactionsRef,
    inFlightSaveFileIdRef,
    isClosingRef,
    pendingEditorCloseQueueRef,
    queueEditorCloseRequests,
    releaseCloseDialogGuardAfterDebounce,
    saveDialogFileId,
    setSaveDialogError,
    setSaveDialogFileId,
    settleQueuedClose,
    waitForFileClosed,
    windowCloseAfterDirtyRef
  } = controller
  const handleSaveDialogSave = useCallback(async () => {
    if (isClosingRef.current || !saveDialogFileId) {
      return
    }
    isClosingRef.current = true
    const fileId = saveDialogFileId
    setSaveDialogError(null)
    const tabId = queuedEditorCloseTabId(fileId)
    const file = useAppStore.getState().openFiles.find((candidate) => candidate.id === fileId)
    if (!file) {
      settleQueuedClose(fileId)
      advanceEditorCloseQueue()
      releaseCloseDialogGuardAfterDebounce()
      return
    }

    const keepsTab = isWindowClosePrompt(fileId)
    setSaveDialogFileId(null)
    let notClosedReason: 'blocked-stale' | 'not-utf8' | 'not-saved' | null = null
    const answered = new Promise<boolean>((resolve) => {
      const detail: EditorSaveAndCloseDetail = {
        fileId,
        tabId,
        onNotClosed: (reason) => {
          notClosedReason = reason
          resolve(false)
        },
        onSavedOpen: keepsTab ? () => resolve(true) : undefined
      }
      window.dispatchEvent(new CustomEvent(ORCA_EDITOR_SAVE_AND_CLOSE_EVENT, { detail }))
    })
    const saved = await awaitEditorSave(
      fileId,
      waitForFileClosed(fileId, 10_000, tabId),
      answered,
      inFlightSaveFileIdRef
    )
    if (!saved) {
      if (!useAppStore.getState().openFiles.some((candidate) => candidate.id === fileId)) {
        settleQueuedClose(fileId)
        advanceEditorCloseQueue()
        releaseCloseDialogGuardAfterDebounce()
        return
      }
      const errorMessage =
        notClosedReason === 'blocked-stale'
          ? translate('auto.components.editor.editor.save.stale.notice', EDITOR_STALE_SAVE_MESSAGE)
          : notClosedReason === 'not-utf8'
            ? translate(
                'auto.components.editor.editor.save.notUtf8.refused',
                EDITOR_NOT_UTF8_SAVE_MESSAGE
              )
            : translate(
                'auto.components.Terminal.a2a279b32a',
                'Save timed out or failed. Fix errors before closing.'
              )
      // The window close may have ended while the save ran.
      if (!keepsTab || windowCloseAfterDirtyRef.current) {
        // Why: the reopened z-[80] dialog covers toasts (max z-60), so show the failure inline instead.
        setSaveDialogError({ fileId, message: errorMessage })
        setSaveDialogFileId(fileId)
      } else {
        toast.error(errorMessage)
      }
      isClosingRef.current = false
      return
    }
    if (!keepsTab) {
      settleQueuedClose(fileId)
    }
    advanceEditorCloseQueue()
    releaseCloseDialogGuardAfterDebounce()
  }, [
    advanceEditorCloseQueue,
    queuedEditorCloseTabId,
    isWindowClosePrompt,
    inFlightSaveFileIdRef,
    isClosingRef,
    releaseCloseDialogGuardAfterDebounce,
    saveDialogFileId,
    setSaveDialogError,
    setSaveDialogFileId,
    settleQueuedClose,
    waitForFileClosed,
    windowCloseAfterDirtyRef
  ])

  const handleSaveDialogDiscard = useCallback(async () => {
    if (isClosingRef.current || !saveDialogFileId) {
      return
    }
    isClosingRef.current = true
    const fileId = saveDialogFileId
    setSaveDialogError(null)
    setSaveDialogFileId(null)
    if (isWindowClosePrompt(fileId)) {
      dropEditsOnClose(fileId)
      advanceEditorCloseQueue()
      releaseCloseDialogGuardAfterDebounce()
      return
    }
    const tabId = queuedEditorCloseTabId(fileId)
    const state = useAppStore.getState()
    const tab = tabId ? editorCloseTarget(state, tabId).tab : undefined
    if (tabId && (!tab || !editorTabNeedsSavePrompt(state, tab))) {
      if (tab) {
        state.closeUnifiedTab(tab.id)
      }
    } else {
      await discardEditorFileChangesAndClose(fileId, tabId)
    }
    settleQueuedClose(fileId)
    advanceEditorCloseQueue()
    releaseCloseDialogGuardAfterDebounce()
  }, [
    advanceEditorCloseQueue,
    queuedEditorCloseTabId,
    isWindowClosePrompt,
    isClosingRef,
    releaseCloseDialogGuardAfterDebounce,
    saveDialogFileId,
    setSaveDialogError,
    setSaveDialogFileId,
    settleQueuedClose
  ])

  const handleSaveDialogCancel = useCallback(() => {
    if (isClosingRef.current) {
      return
    }
    isClosingRef.current = true
    pendingEditorCloseQueueRef.current = []
    closedReactionsRef.current.clear()
    if (windowCloseAfterDirtyRef.current) {
      cancelNativeWindowClose()
    }
    setSaveDialogError(null)
    setSaveDialogFileId(null)
    releaseCloseDialogGuardAfterDebounce()
  }, [
    cancelNativeWindowClose,
    closedReactionsRef,
    isClosingRef,
    pendingEditorCloseQueueRef,
    releaseCloseDialogGuardAfterDebounce,
    setSaveDialogError,
    setSaveDialogFileId,
    windowCloseAfterDirtyRef
  ])

  useEffect(() => {
    const onRequestEditorClose = (event: Event): void => {
      const customEvent = event as CustomEvent<EditorRequestFileCloseDetail>
      const fileId = customEvent.detail?.fileId
      if (!fileId) {
        return
      }
      const onClosed = customEvent.detail?.onClosed
      if (onClosed) {
        closedReactionsRef.current.set(fileId, onClosed)
      }
      queueEditorCloseRequests([customEvent.detail.tabId ?? fileId])
    }
    window.addEventListener(
      ORCA_EDITOR_REQUEST_FILE_CLOSE_EVENT,
      onRequestEditorClose as EventListener
    )
    return () =>
      window.removeEventListener(
        ORCA_EDITOR_REQUEST_FILE_CLOSE_EVENT,
        onRequestEditorClose as EventListener
      )
  }, [closedReactionsRef, queueEditorCloseRequests])

  return { handleSaveDialogSave, handleSaveDialogDiscard, handleSaveDialogCancel }
}

export type TerminalEditorCloseController = TerminalEditorCloseQueueController &
  ReturnType<typeof useTerminalEditorCloseDialogActions>
