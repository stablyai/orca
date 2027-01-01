import { useCallback, useEffect, useRef } from 'react'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { DroppedHostPath } from '@/runtime/hosts/wsl/add-repo-wsl-host-folder-picker'
import type { AddRepoDialogStep } from '../dialog/add-repo-dialog-types'

/** Prefill the host path for a drop or an accepted WSL host offer. */
export function useAddRepoWslHostPaths({
  isOpen,
  droppedHostPath,
  selectedHostId,
  setServerPath,
  addServerPath,
  setStep
}: {
  isOpen: boolean
  droppedHostPath: DroppedHostPath | null
  selectedHostId: ExecutionHostId | null
  setServerPath: (path: string) => void
  addServerPath: (path: string) => void
  setStep: (step: AddRepoDialogStep) => void
}): {
  /** Only the prefilled path skips the host browser. */
  prefilledServerPath: string | null
  clearPrefilledServerPath: () => void
} {
  // Why a ref: every write is paired with setServerPath or setStep, which re-render the dialog.
  const prefilledServerPathRef = useRef<string | null>(null)
  const clearPrefilledServerPath = useCallback(() => {
    prefilledServerPathRef.current = null
  }, [])
  const handledDropRef = useRef<DroppedHostPath | null>(null)

  // Wait for a dropped host to become selectable; handle each drop once.
  useEffect(() => {
    if (!isOpen) {
      handledDropRef.current = null
      return
    }
    if (
      !droppedHostPath ||
      handledDropRef.current === droppedHostPath ||
      selectedHostId !== droppedHostPath.hostId
    ) {
      return
    }
    handledDropRef.current = droppedHostPath
    prefilledServerPathRef.current = droppedHostPath.path
    setServerPath(droppedHostPath.path)
    setStep('server-path')
    if (droppedHostPath.addNow) {
      addServerPath(droppedHostPath.path)
    }
  }, [addServerPath, droppedHostPath, isOpen, selectedHostId, setServerPath, setStep])

  return {
    prefilledServerPath: prefilledServerPathRef.current,
    clearPrefilledServerPath
  }
}
