import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { windowsDrivePathToLinux } from '#shared/file-access/wsl-paths'
import { isWslHostRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import type { WslHostWindowsDriveRefusal } from '#shared/remote-runtime/wsl-hosts/wsl-host-windows-drive-refusal'
import {
  addWslHostWindowsDriveFolder,
  showWslHostWindowsDriveFolderUpdateRequired,
  wslHostServesWindowsDriveFolders
} from '@/lib/workspace/creation/wsl-host-windows-drive-folder'
import type { Repo } from '#shared/repository/repo-types'

export type WslHostWindowsDriveFolderAdd = {
  distro: string
  busy: boolean
  /** Adds the refused Windows-drive folder on the WSL host, agents and terminals only. */
  add: (windowsPath: string) => void
}

/** The refusal notice's explicit "agents only" choice; null when the selected host is not a WSL host. */
export function useWslHostWindowsDriveFolderAdd({
  selectedHostId,
  projectGroupId,
  onRefused,
  onAdded
}: {
  selectedHostId: ExecutionHostId | null
  projectGroupId?: string
  onRefused: (refusal: WslHostWindowsDriveRefusal) => void
  onAdded: (repo: Repo) => void
}): WslHostWindowsDriveFolderAdd | null {
  const parsed = parseExecutionHostId(selectedHostId)
  const environmentId = parsed?.kind === 'runtime' ? parsed.environmentId : null
  const distro = useAppStoreKey('runtimeEnvironments', (runtimeEnvironments) => {
    const environment = environmentId
      ? runtimeEnvironments.find((entry) => entry.id === environmentId)
      : undefined
    return environment && isWslHostRuntimeEnvironment(environment)
      ? environment.orcadDeployment.distro
      : null
  })
  const [busy, setBusy] = useState(false)
  const request = useRef(0)
  const reset = useCallback(() => {
    request.current++
    setBusy(false)
  }, [])
  // A drive add can finish after the notice closes or switches hosts.
  useLayoutEffect(() => (environmentId ? reset : undefined), [environmentId, reset])

  const add = useCallback(
    (windowsPath: string) => {
      const linuxPath = windowsDrivePathToLinux(windowsPath)
      if (!environmentId || !distro || !linuxPath) {
        return
      }
      const id = ++request.current
      setBusy(true)
      void addWslHostWindowsDriveFolder(
        {
          environmentId,
          distro,
          linuxPath,
          onWindowsDriveRefusal: (refusal) => {
            if (id === request.current) {
              onRefused(refusal)
            }
          }
        },
        {
          servesWindowsDriveFolders: wslHostServesWindowsDriveFolders,
          addRepoPath: (path, kind, options) =>
            appStoreActions.addRepoPath(path, kind, { ...options, projectGroupId }),
          onUpdateRequired: showWslHostWindowsDriveFolderUpdateRequired
        }
      )
        .then((repo) => {
          if (repo && id === request.current) {
            onAdded(repo)
          }
        })
        .finally(() => {
          if (id === request.current) {
            setBusy(false)
          }
        })
    },
    [distro, environmentId, onAdded, onRefused, projectGroupId]
  )
  return environmentId && distro ? { distro, busy, add } : null
}
