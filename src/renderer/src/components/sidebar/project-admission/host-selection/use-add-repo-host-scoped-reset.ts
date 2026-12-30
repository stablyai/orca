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
  abortLocalClone,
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
  resetLocalFolderFlow: (hostChosen: boolean) => void
  resetServerPathFlow: Reset
  resetCloneFlow: Reset
  abortLocalClone: Reset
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
        resetLocalFolderFlow(change !== undefined)
      }
      if (!change?.keepsHost) {
        resetServerPathFlow()
      }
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
    // Closing/backing out must abort an active clone instead of leaving it running on disk.
    abortLocalClone()
    setStep('add')
    resetHostScopedState()
    resetNestedImportFlow()
    resetNestedRepoReviewState()
  }, [
    abortLocalClone,
    resetHostScopedState,
    resetNestedImportFlow,
    resetNestedRepoReviewState,
    setStep
  ])

  useAddRepoHostChangeReset({
    isOpen,
    selectedHostId,
    requestedHostId,
    onResetClosed: resetState,
    onResetHostScopedState: resetHostScopedState
  })
  return resetState
}
