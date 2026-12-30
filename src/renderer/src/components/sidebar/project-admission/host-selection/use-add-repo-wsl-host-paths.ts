import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { getWindowsPathAccess } from '@/lib/files/os-open/windows-path-access'
import { browseRuntimeServerDirectory } from '@/runtime/files/reads/runtime-server-directory-browser'
import type { AddRepoDialogStep } from '../dialog/add-repo-dialog-types'
import {
  pickWslHostFolder,
  type DroppedHostPath
} from '@/runtime/hosts/wsl/add-repo-wsl-host-folder-picker'
import type { WslHostWindowsDriveRefusal } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-windows-drive-refusal'

/** Prefill the host-path step from Windows drops or the folder picker for a WSL distro. */
export function useAddRepoWslHostPaths({
  isOpen,
  droppedHostPath,
  selectedHostId,
  setServerPath,
  addServerPath,
  setStep,
  onWindowsDriveRefusal
}: {
  isOpen: boolean
  droppedHostPath: DroppedHostPath | null
  selectedHostId: ExecutionHostId | null
  setServerPath: (path: string) => void
  addServerPath: (path: string) => void
  setStep: (step: AddRepoDialogStep) => void
  onWindowsDriveRefusal: (refusal: WslHostWindowsDriveRefusal) => void
}): {
  browseWslHost: (() => void) | null
  /** The last path Windows handed over; only that path skips the host's own browser. */
  prefilledServerPath: string | null
  clearPrefilledServerPath: () => void
} {
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  // Why a ref: every write is paired with setServerPath or setStep, which re-render the dialog.
  const prefilledServerPathRef = useRef<string | null>(null)
  const clearPrefilledServerPath = useCallback(() => {
    prefilledServerPathRef.current = null
  }, [])
  const setPickedServerPath = useCallback(
    (path: string) => {
      prefilledServerPathRef.current = path
      setServerPath(path)
    },
    [setServerPath]
  )
  const access = useMemo(
    () => getWindowsPathAccess(selectedHostId, runtimeEnvironments),
    [runtimeEnvironments, selectedHostId]
  )
  const pickerOwnerRef = useRef<ExecutionHostId | null>(null)
  useEffect(() => {
    pickerOwnerRef.current = isOpen ? selectedHostId : null
  }, [isOpen, selectedHostId])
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
    setPickedServerPath(droppedHostPath.path)
    setStep('server-path')
    if (droppedHostPath.addNow) {
      addServerPath(droppedHostPath.path)
    }
  }, [addServerPath, droppedHostPath, isOpen, selectedHostId, setPickedServerPath, setStep])

  const browseWslHost = useCallback(async (): Promise<void> => {
    const host = parseExecutionHostId(selectedHostId)
    if (!access || host?.kind !== 'runtime') {
      return
    }
    const linuxPath = await pickWslHostFolder(access, {
      readHome: async () =>
        (await browseRuntimeServerDirectory(host.environmentId, '~')).resolvedPath,
      pickDirectory: (args) => window.api.shell.pickDirectory(args),
      onWindowsDriveRefusal
    })
    // Why: the dialog may have closed or switched hosts while Windows' picker was up.
    if (!linuxPath || pickerOwnerRef.current !== selectedHostId) {
      return
    }
    setPickedServerPath(linuxPath)
    setStep('server-path')
  }, [access, onWindowsDriveRefusal, selectedHostId, setPickedServerPath, setStep])

  return {
    browseWslHost: access ? () => void browseWslHost() : null,
    prefilledServerPath: prefilledServerPathRef.current,
    clearPrefilledServerPath
  }
}
