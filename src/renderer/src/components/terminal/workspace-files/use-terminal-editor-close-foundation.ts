import { useCallback, useRef, useState } from 'react'
import { CLOSE_DIALOG_DEBOUNCE_MS } from '../workbench/terminal-workspace-model'
import {
  assessWindowCloseRunningWork,
  WINDOW_CLOSE_PROBE_TIMEOUT_MS,
  type WindowCloseRunningWork
} from '../tab-lifecycle/window-close-running-work'
import type { TerminalWorkspaceProjectionController } from '../workbench/use-terminal-workspace-projection'
import {
  cancelWindowClose,
  prepareWindowCloseCheckpoint
} from '../../../app-shell/shutdown/window-close-request-coordinator'
import { showShutdownCheckpointFailureToast } from '@/app-shell/shutdown/shutdown-checkpoint-failure-toast'
import {
  closeUntitledFilesDroppedOnClose,
  keepDroppedEdits
} from '../../editor/save/flush/discard-editor-file-changes'
import {
  restoreViewBeforeClosePrompts,
  type StateBeforeClosePrompts
} from './view-before-close-prompts'
import { useAppStore } from '../../../store/index'

export type PendingWindowClose = { isQuitting: boolean; stateBefore: StateBeforeClosePrompts }

export function useTerminalEditorCloseFoundation(
  controller: TerminalWorkspaceProjectionController
) {
  const { openFiles } = controller
  const [saveDialogFileId, setSaveDialogFileId] = useState<string | null>(null)
  const [saveDialogErrorState, setSaveDialogError] = useState<{
    fileId: string
    message: string
  } | null>(null)
  const saveDialogFile = saveDialogFileId
    ? openFiles.find((file) => file.id === saveDialogFileId)
    : null
  const saveDialogError =
    saveDialogErrorState && saveDialogErrorState.fileId === saveDialogFileId
      ? saveDialogErrorState.message
      : null
  const pendingEditorCloseQueueRef = useRef<string[]>([])
  // Why: a close request can carry what to do once its file actually closes; cancel drops it.
  const closedReactionsRef = useRef(new Map<string, () => void>())
  const inFlightSaveFileIdRef = useRef<string | null>(null)
  const isClosingRef = useRef(false)
  const closeDialogDebounceTimersRef = useRef<Set<number>>(new Set())
  const releaseCloseDialogGuardAfterDebounce = useCallback(() => {
    const timer = window.setTimeout(() => {
      closeDialogDebounceTimersRef.current.delete(timer)
      isClosingRef.current = false
    }, CLOSE_DIALOG_DEBOUNCE_MS)
    closeDialogDebounceTimersRef.current.add(timer)
  }, [])
  const [windowCloseDialogOpen, setWindowCloseDialogOpen] = useState(false)
  // Distinguish reported live work from unreachable hosts; loss of contact cannot prove running processes (docs/agents-md-refs/ssh-execution-boundary.md).
  const [windowCloseDialogKind, setWindowCloseDialogKind] =
    useState<Exclude<WindowCloseRunningWork['kind'], 'none'>>('running')
  const windowCloseAfterDirtyRef = useRef<PendingWindowClose | null>(null)

  /** The window stays open: its close prompts go, and no answer to them counts. */
  const endWindowClose = useCallback(() => {
    keepDroppedEdits()
    setWindowCloseDialogOpen(false)
    const pendingClose = windowCloseAfterDirtyRef.current
    windowCloseAfterDirtyRef.current = null
    // A queued tab was asked to close by itself, so its prompt stays.
    if (pendingClose && pendingEditorCloseQueueRef.current.length === 0) {
      restoreViewBeforeClosePrompts(useAppStore.getState(), pendingClose.stateBefore)
      setSaveDialogFileId(null)
      setSaveDialogError(null)
    }
  }, [])

  const cancelNativeWindowClose = useCallback(() => {
    endWindowClose()
    cancelWindowClose()
  }, [endWindowClose])

  const confirmNativeWindowClose = useCallback(async () => {
    // Bounded like the running-work probe: an unreachable host cannot trap the window.
    await closeUntitledFilesDroppedOnClose(WINDOW_CLOSE_PROBE_TIMEOUT_MS)
    // Capture only after every close guard commits so canceled process prompts cannot consume App’s unload guard.
    const accepted = await prepareWindowCloseCheckpoint()
    if (accepted === null) {
      return
    }
    if (!accepted) {
      // Report checkpoint-vetoed quits instead of silently trapping the window (#15352); dirty-file vetoes provide no reason.
      showShutdownCheckpointFailureToast()
      cancelNativeWindowClose()
      return
    }
    window.api.ui.confirmWindowClose()
  }, [cancelNativeWindowClose])

  const proceedToNativeWindowClose = useCallback(
    (isQuitting: boolean) => {
      void assessWindowCloseRunningWork({ isQuitting })
        .then((runningWork) => {
          if (runningWork.kind === 'none') {
            void confirmNativeWindowClose()
            return
          }
          setWindowCloseDialogKind(runningWork.kind)
          setWindowCloseDialogOpen(true)
        })
        // Assessment exceptions prove neither live nor exited work; fall through so an unexpected store error cannot trap the window.
        .catch(() => {
          void confirmNativeWindowClose()
        })
    },
    [confirmNativeWindowClose]
  )

  return {
    saveDialogFileId,
    setSaveDialogFileId,
    saveDialogFile,
    saveDialogError,
    setSaveDialogError,
    pendingEditorCloseQueueRef,
    closedReactionsRef,
    inFlightSaveFileIdRef,
    isClosingRef,
    closeDialogDebounceTimersRef,
    releaseCloseDialogGuardAfterDebounce,
    windowCloseDialogOpen,
    setWindowCloseDialogOpen,
    windowCloseDialogKind,
    windowCloseAfterDirtyRef,
    endWindowClose,
    cancelNativeWindowClose,
    confirmNativeWindowClose,
    proceedToNativeWindowClose
  }
}

export type TerminalEditorCloseFoundation = TerminalWorkspaceProjectionController &
  ReturnType<typeof useTerminalEditorCloseFoundation>
