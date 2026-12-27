import { isPathOutsideAllowedDirectoriesError } from '#shared/file-access/local-file-access'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import { WslDistroStoppedError } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { recheckHeldWslDistros } from '../../../wsl/filesystem/wsl-stopped-distro-hold'
import { stoppedDistroOfUncheckedPath } from '../../../workspaces/authorized-roots/registered-worktree-roots-cache'

/**
 * Authorizes a Windows path whose project's Git runs in a distro. A click looks again for a distro
 * started outside Orca, and a path only that distro can confirm is refused by naming the distro.
 */
export async function authorizePastStoppedDistro(
  path: string,
  store: RuntimeStore,
  authorize: () => Promise<string>,
  options: { userAct: boolean }
): Promise<string> {
  try {
    return await authorize()
  } catch (error) {
    if (process.platform !== 'win32' || !isPathOutsideAllowedDirectoriesError(error)) {
      throw error
    }
    if (options.userAct && (await recheckHeldWslDistros())) {
      return authorize()
    }
    const distro = stoppedDistroOfUncheckedPath(path, store)
    throw distro ? new WslDistroStoppedError(distro, { retryStartsIt: false }) : error
  }
}
