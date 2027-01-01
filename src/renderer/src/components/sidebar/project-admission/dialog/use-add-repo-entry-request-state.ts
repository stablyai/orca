import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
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
  if (entryRequest?.kind === 'server-ssh') {
    return 'remote'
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

/** Lists the server's SSH hosts once for a request that opens on them, after the host reset. */
export function useOpenServerSshEntry({
  isOpen,
  entryRequest,
  selectedHostId,
  openRemoteStep
}: {
  isOpen: boolean
  entryRequest: AddRepoDialogEntryRequest | null
  selectedHostId: ExecutionHostId | null
  openRemoteStep: () => Promise<void>
}): void {
  const openedIdRef = useRef<number | null>(null)
  useEffect(() => {
    if (!isOpen) {
      openedIdRef.current = null
    } else if (
      entryRequest?.kind === 'server-ssh' &&
      openedIdRef.current !== entryRequest.id &&
      selectedHostId === entryRequest.hostId
    ) {
      openedIdRef.current = entryRequest.id
      void openRemoteStep()
    }
  }, [entryRequest, isOpen, openRemoteStep, selectedHostId])
}

/** Applies an entry request's refusal or clone URL once, after the host reset that would erase it. */
export function useApplyEntryRequest({
  isOpen,
  entryRequest,
  selectedHostId,
  setCloneUrl
}: {
  isOpen: boolean
  entryRequest: AddRepoDialogEntryRequest | null
  selectedHostId: ExecutionHostId | null
  setCloneUrl: (url: string) => void
}): void {
  const [appliedId, setAppliedId] = useState<number | null>(null)
  if (!isOpen && appliedId !== null) {
    setAppliedId(null)
  } else if (
    isOpen &&
    entryRequest?.kind === 'clone' &&
    entryRequest.cloneUrl &&
    appliedId !== entryRequest.id &&
    selectedHostId === entryRequest.hostId
  ) {
    setAppliedId(entryRequest.id)
    setCloneUrl(entryRequest.cloneUrl)
  }
}
