import { useCallback } from 'react'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { AddRepoDialogStep } from '../dialog/add-repo-dialog-types'
import { useAddRepoHostChangeReset, type HostScopedReset } from './use-add-repo-host-change-reset'

type Reset = () => void

/** Resets the dialog on close and Back, and its host-scoped flows on a host change; returns the full reset. */
export function useAddRepoHostScopedReset({
  isOpen,
  hostSelection: { selectedHostId, requestedHostId },
  setStep,
  setIsAdding,
  setAddProjectBusyLabel,
  resetLocalFolderFlow,
  resetServerPathFlow,
  resetCloneFlow,
  detachCloneToBackground,
  resetCreateDefaultState,
  resetCreateState,
  resetRemoteState,
  resetNestedImportFlow,
  resetNestedRepoReviewState
}: {
  isOpen: boolean
  hostSelection: { selectedHostId: ExecutionHostId | null; requestedHostId: ExecutionHostId }
  setStep: (step: AddRepoDialogStep) => void
  setIsAdding: (isAdding: boolean) => void
  setAddProjectBusyLabel: (label: null) => void
  resetLocalFolderFlow: Reset
  resetServerPathFlow: Reset
  resetCloneFlow: Reset
  detachCloneToBackground: Reset
  resetCreateDefaultState: Reset
  resetCreateState: Reset
  resetRemoteState: Reset
  resetNestedImportFlow: Reset
  resetNestedRepoReviewState: Reset
}): Reset {
  const resetHostScopedState = useCallback(
    (change?: HostScopedReset) => {
      // Why: the selected host settling is no user choice; it must not drop an in-flight local add.
      if (!change?.settled) {
        setIsAdding(false)
        setAddProjectBusyLabel(null)
        resetLocalFolderFlow()
      }
      resetServerPathFlow()
      resetCloneFlow()
      resetCreateDefaultState()
      resetCreateState()
      resetRemoteState()
    },
    [
      resetCloneFlow,
      resetCreateDefaultState,
      resetCreateState,
      resetLocalFolderFlow,
      resetRemoteState,
      resetServerPathFlow,
      setAddProjectBusyLabel,
      setIsAdding
    ]
  )

  const resetState = useCallback(() => {
    setStep('add')
    resetHostScopedState()
    resetNestedImportFlow()
    resetNestedRepoReviewState()
  }, [resetHostScopedState, resetNestedImportFlow, resetNestedRepoReviewState, setStep])

  // Any close keeps an in-flight clone running in the background.
  const resetClosed = useCallback(() => {
    detachCloneToBackground()
    resetState()
  }, [detachCloneToBackground, resetState])

  useAddRepoHostChangeReset({
    isOpen,
    selectedHostId,
    requestedHostId,
    onResetClosed: resetClosed,
    onResetHostScopedState: resetHostScopedState
  })
  return resetState
}
