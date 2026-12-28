import { isPathOutsideAllowedDirectoriesError } from '#shared/file-access/local-file-access'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import { WslDistroStoppedError } from '../../../wsl/filesystem/wsl-unc-access-gate'
import {
  recheckHeldWslDistros,
  wslStoppedDistroHoldsEnded
} from '../../../wsl/filesystem/wsl-stopped-distro-hold'
import { stoppedDistroOfUncheckedPath } from '../../../workspaces/authorized-roots/registered-worktree-roots-cache'
import { isPathAllowed } from '../../../filesystem/access/filesystem-auth'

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
  const holdsEnded = wslStoppedDistroHoldsEnded()
  try {
    return await authorize()
  } catch (error) {
    if (!isPathOutsideAllowedDirectoriesError(error)) {
      throw error
    }
    if (options.userAct) {
      await recheckHeldWslDistros()
      // Another click's look may have ended the hold while this one was being refused.
      if (wslStoppedDistroHoldsEnded() !== holdsEnded) {
        return authorize().catch((again: unknown) => explainRefusal(again, path, store))
      }
    }
    return explainRefusal(error, path, store)
  }
}

async function explainRefusal(error: unknown, path: string, store: RuntimeStore): Promise<never> {
  const distro = isPathOutsideAllowedDirectoriesError(error)
    ? stoppedDistroOfUncheckedPath(path, store)
    : null
  // A path inside an allowed root is refused for a link leading out, which the Explorer handles.
  if (distro && !(await isPathAllowed(path, store))) {
    throw new WslDistroStoppedError(distro, { retryStartsIt: false })
  }
  throw error
}
