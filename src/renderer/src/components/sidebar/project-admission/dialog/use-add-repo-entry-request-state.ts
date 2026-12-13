import { useState, type Dispatch, type SetStateAction } from 'react'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { WslHostWindowsDriveRefusal } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-windows-drive-refusal'
import type { AddRepoDialogEntryRequest, AddRepoDialogStep } from './add-repo-dialog-types'

function stepForEntryRequest(entryRequest: AddRepoDialogEntryRequest | null): AddRepoDialogStep {
  if (entryRequest?.kind === 'clone') {
    return 'clone'
  }
  if (entryRequest?.kind === 'create') {
    return 'create'
  }
  if (entryRequest?.kind === 'browse-runtime') {
    return 'server-path'
  }
  return 'add'
}

export function useAddRepoEntryStepState(
  isOpen: boolean,
  entryRequest: AddRepoDialogEntryRequest | null
): [AddRepoDialogStep, Dispatch<SetStateAction<AddRepoDialogStep>>] {
  const activeOpenToken = isOpen ? (entryRequest?.id ?? 'open') : null
  const [lastOpenToken, setLastOpenToken] = useState<number | string | null>(activeOpenToken)
  const [step, setStep] = useState<AddRepoDialogStep>(() =>
    isOpen ? stepForEntryRequest(entryRequest) : 'add'
  )
  if (lastOpenToken !== activeOpenToken) {
    setLastOpenToken(activeOpenToken)
    if (isOpen) {
      setStep(stepForEntryRequest(entryRequest))
    }
  }
  return [step, setStep]
}

/** Applies an entry request's refusal or clone URL once, after the host reset that would erase it. */
export function useApplyEntryRequest({
  isOpen,
  entryRequest,
  selectedHostId,
  showRefusal,
  setCloneUrl
}: {
  isOpen: boolean
  entryRequest: AddRepoDialogEntryRequest | null
  selectedHostId: ExecutionHostId | null
  showRefusal: (refusal: WslHostWindowsDriveRefusal, step?: 'add' | 'create') => void
  setCloneUrl: (url: string) => void
}): void {
  const [appliedId, setAppliedId] = useState<number | null>(null)
  if (!isOpen && appliedId !== null) {
    setAppliedId(null)
  } else if (
    isOpen &&
    entryRequest &&
    appliedId !== entryRequest.id &&
    selectedHostId === entryRequest.hostId
  ) {
    if (entryRequest.kind === 'wsl-windows-drive-refusal') {
      setAppliedId(entryRequest.id)
      showRefusal(entryRequest.refusal, 'add')
    } else if (entryRequest.kind === 'clone' && entryRequest.cloneUrl) {
      setAppliedId(entryRequest.id)
      setCloneUrl(entryRequest.cloneUrl)
    }
  }
}
