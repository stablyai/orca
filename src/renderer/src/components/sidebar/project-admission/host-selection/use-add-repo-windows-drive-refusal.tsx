import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { WslHostWindowsDriveRefusal } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-windows-drive-refusal'
import type { AddRepoExistingWorkspaceSource } from '../../../../../../shared/telemetry/schemas/telemetry-property-schemas'
import { isWindowsDesktopClient } from '@/lib/files/os-open/windows-path-access'
import type { AddRepoDialogStep } from '../dialog/add-repo-dialog-types'
import { AddRepoWindowsDriveNotice } from './AddRepoWindowsDriveNotice'
import { useWslHostWindowsDriveFolderAdd } from './use-wsl-host-windows-drive-folder-add'
import type { Repo } from '../../../../../../shared/repository/repo-types'

type RefusedAction = 'add' | 'create'

/**
 * Holds a WSL host's Windows drive refusal and switches the open dialog to this computer to add
 * the folder there. Call after the dialog's host-change reset: its effect must run first, or it
 * cancels the add this hook starts in the same commit.
 */
export function useAddRepoWindowsDriveRefusal({
  isOpen,
  selectedHostId,
  selectHost,
  addLocalPath,
  createStep,
  closeForFolderHandoff
}: {
  isOpen: boolean
  selectedHostId: ExecutionHostId | null
  selectHost: (hostId: ExecutionHostId) => Promise<boolean>
  addLocalPath: (path: string, source: AddRepoExistingWorkspaceSource) => Promise<unknown>
  /** A refused create reopens the create step on this computer with the parent folder filled in. */
  createStep: {
    setStep: (step: AddRepoDialogStep) => void
    setCreateParent: (path: string) => void
    setCreateKind: (kind: 'git' | 'folder') => void
  }
  /** Closes the dialog once the agents-only folder is added on the WSL host. */
  closeForFolderHandoff: (repo: Repo) => void
}): {
  busy: boolean
  notice: ReactNode
  showRefusal: (
    refusal: WslHostWindowsDriveRefusal,
    action?: RefusedAction,
    createKind?: 'git' | 'folder'
  ) => void
} {
  const [shown, setShown] = useState<{
    refusal: WslHostWindowsDriveRefusal
    action: RefusedAction
    createKind?: 'git' | 'folder'
    hostId: ExecutionHostId | null
  } | null>(null)
  const [wasOpen, setWasOpen] = useState(isOpen)
  // Closing the dialog drops its refusal (adjusted during render, not in an effect).
  if (wasOpen !== isOpen) {
    setWasOpen(isOpen)
    if (!isOpen) {
      setShown(null)
    }
  }
  const pendingRef = useRef<{
    path: string
    action: RefusedAction
    createKind?: 'git' | 'folder'
  } | null>(null)

  useEffect(() => {
    const pending = pendingRef.current
    if (!isOpen) {
      pendingRef.current = null
      return
    }
    if (!pending || selectedHostId !== LOCAL_EXECUTION_HOST_ID) {
      return
    }
    pendingRef.current = null
    if (pending.action === 'create') {
      createStep.setStep('create')
      createStep.setCreateParent(pending.path)
      if (pending.createKind) {
        createStep.setCreateKind(pending.createKind)
      }
      return
    }
    void addLocalPath(pending.path, 'local_folder_picker')
  }, [addLocalPath, createStep, isOpen, selectedHostId])

  const action = shown?.action ?? 'add'
  const createKind = shown?.createKind
  const addOnThisComputer = useCallback(
    (windowsPath: string) => {
      const pending = { path: windowsPath, action, createKind }
      pendingRef.current = pending
      void selectHost(LOCAL_EXECUTION_HOST_ID).then((selected) => {
        // Not switched: a later manual switch to this computer must not fire this add.
        if (!selected && pendingRef.current === pending) {
          pendingRef.current = null
        }
      })
    },
    [action, createKind, selectHost]
  )
  const showRefusal = useCallback(
    (
      refusal: WslHostWindowsDriveRefusal,
      refusedAction: RefusedAction = 'add',
      refusedCreateKind?: 'git' | 'folder'
    ) =>
      setShown({
        refusal,
        action: refusedAction,
        createKind: refusedCreateKind,
        hostId: selectedHostId
      }),
    [selectedHostId]
  )

  // Only an add, never a create: creating on a Windows drive goes through this computer instead of WSL 9P.
  const addForAgents = useWslHostWindowsDriveFolderAdd({
    selectedHostId: isOpen && action === 'add' ? selectedHostId : null,
    onRefused: (refusal) => setShown({ refusal, action: 'add', hostId: selectedHostId }),
    onAdded: closeForFolderHandoff
  })

  return {
    busy: addForAgents?.busy ?? false,
    // A refusal belongs to the host that produced it.
    notice:
      shown && shown.hostId === selectedHostId ? (
        <AddRepoWindowsDriveNotice
          refusal={shown.refusal}
          // Only a Windows desktop can add a Windows drive folder on this computer.
          onAddOnThisComputer={isWindowsDesktopClient() ? addOnThisComputer : null}
          addForAgents={addForAgents}
        />
      ) : null,
    showRefusal
  }
}
