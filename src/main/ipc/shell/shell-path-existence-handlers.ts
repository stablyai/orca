import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import {
  validatePathExistenceBatch,
  type ShellPathExistence
} from '../../../shared/file-access/path-existence-batch'
import { pathExists } from './shell-owned-path-target'
import {
  guardWslUncPathAccess,
  WslDistroStoppedError
} from '../../wsl/filesystem/wsl-unc-access-gate'
import { errorMessage } from '../../../shared/errors/error-message'
import {
  isPermittedShellNetworkPath,
  permitShellNetworkPaths,
  type ShellCorePort
} from './shell-core-port'

/** Existence checks of host paths; a stopped WSL distro's UNC path is refused unless a user act asks. */
export function registerShellPathExistenceHandlers(
  ipc: IpcHandleRegistrar,
  core: Pick<ShellCorePort, 'permitNetworkPaths'>
): void {
  ipc.handle('shell:pathsExist', async (_event, paths: string[]): Promise<ShellPathExistence[]> => {
    validatePathExistenceBatch(paths)
    // Chat link renders and terminal hovers ask unprompted: a stat of a stopped distro's UNC path
    // boots it. Refuse that path alone, so the caller retries it and keeps the rest.
    const permitted = await permitShellNetworkPaths(paths, core)
    return Promise.all(
      paths.map(async (path, index) => {
        if (!permitted[index]) {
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
      if (!(await isPermittedShellNetworkPath(filePath, core))) {
        return false
      }
      // Settings mounts ask unprompted, and a UNC stat boots a stopped distro; clicks wake it.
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
