import { isPathOutsideAllowedDirectoriesError } from '#shared/file-access/local-file-access'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import { WslDistroStoppedError } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { recheckHeldWslDistros } from '../../../wsl/filesystem/wsl-stopped-distro-hold'
import { stoppedDistroOfUncheckedPath } from '../../../workspaces/authorized-roots/registered-worktree-roots-cache'

/**
 * Runs the path check. A click that it refuses looks again for a distro started outside Orca, and a
 * refusal that only a stopped distro's Git could lift names that distro. It never allows more itself.
 */
export async function authorizePastStoppedDistro(
  path: string,
  store: RuntimeStore,
  authorize: () => Promise<string>,
  options: { userAct: boolean }
): Promise<string> {
  try {
    try {
      return await authorize()
    } catch (error) {
      if (
        !options.userAct ||
        !isPathOutsideAllowedDirectoriesError(error) ||
        !(await recheckHeldWslDistros())
      ) {
        throw error
      }
    }
    return await authorize()
  } catch (error) {
    const distro = isPathOutsideAllowedDirectoriesError(error)
      ? stoppedDistroOfUncheckedPath(path, store)
      : null
    throw distro ? new WslDistroStoppedError(distro, { retryStartsIt: false }) : error
  }
}
