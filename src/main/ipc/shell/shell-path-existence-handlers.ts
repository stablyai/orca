import { resolve } from 'node:path'
import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { isPathInsideOrEqual } from '../../../shared/file-access/cross-platform-path'
import {
  validatePathExistenceBatch,
  type ShellPathExistence
} from '../../../shared/file-access/path-existence-batch'
import { pathExists } from './shell-owned-path-target'
import {
  guardWslUncPathAccess,
  WslDistroStoppedError
} from '../../wsl/filesystem/wsl-unc-access-gate'
import {
  isDeviceNamespacePath,
  isNetworkSharePath
} from '../filesystem/access/automatic-load-path-text'
import { extractUncShareHost } from '../../../shared/file-access/unc-host'
import { errorMessage } from '../../../shared/errors/error-message'
import { isApprovedUncHost } from '../filesystem/access/unc-host-approval'
import { getAllowedRoots } from '../filesystem/access/filesystem-allowed-roots'

async function isPermittedUnpromptedPath(filePath: string, store?: RuntimeStore): Promise<boolean> {
  if (isDeviceNamespacePath(filePath)) {
    return false
  }
  if (!isNetworkSharePath(filePath)) {
    return true
  }
  if (!store) {
    return false
  }
  const host = extractUncShareHost(filePath)
  if (host && isApprovedUncHost(host, store.getSettings().allowedUncHosts)) {
    return true
  }
  // External UNC stats trigger outbound SMB/NTLM on Windows; permit only registered SMB workspaces or approved hosts.
  const resolvedTarget = resolve(filePath)
  const roots = await getAllowedRoots(store)
  return roots.some((root) => isPathInsideOrEqual(root, resolvedTarget))
}

/** Existence checks of host paths; a stopped WSL distro's UNC path is refused unless a user act asks (E9). */
export function registerShellPathExistenceHandlers(
  ipc: IpcHandleRegistrar = ipcMain,
  store?: RuntimeStore
): void {
  ipc.handle('shell:pathsExist', async (_event, paths: string[]): Promise<ShellPathExistence[]> => {
    validatePathExistenceBatch(paths)
    // Chat link renders and terminal hovers ask unprompted: a stat of a stopped distro's UNC path
    // boots it (E9). Refuse that path alone, so the caller retries it and keeps the rest.
    return Promise.all(
      paths.map(async (path) => {
        if (!(await isPermittedUnpromptedPath(path, store))) {
          return false
        }
        return guardWslUncPathAccess(path, () => pathExists(path)).catch(
          (error: unknown): ShellPathExistence => ({
            error: errorMessage(error)
          })
        )
      })
    )
  })

  ipc.handle(
    'shell:pathExists',
    async (_event, filePath: string, options?: { wakeWslDistro?: boolean }): Promise<boolean> => {
      if (!(await isPermittedUnpromptedPath(filePath, store))) {
        return false
      }
      // Settings mounts ask unprompted, and a UNC stat boots a stopped distro (E9); clicks wake it.
      return guardWslUncPathAccess(filePath, () => pathExists(filePath), {
        wake: options?.wakeWslDistro === true
      }).catch((error: unknown) => {
        // A mount's own Retry asks again in the background, so it can't start the distro either.
        throw error instanceof WslDistroStoppedError
          ? new WslDistroStoppedError(error.distro, { retryStartsIt: false })
          : error
      })
    }
  )
}
