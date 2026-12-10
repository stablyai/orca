import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { getLocalGitOptionsForRegisteredWorktree } from '../ipc/worktrees/local-worktree-runtime-options'
import {
  blockedWslDistroForPath,
  WslDistroStoppedError,
  WslDistroUnverifiableError
} from '../wsl/filesystem/wsl-unc-access-gate'

/**
 * Refuses an rg listing or search of `rootPath` while its WSL distro isn't confirmed running (E9).
 * Opening a menu, palette or search box is not a start, and both the root's realpath (9P) and the
 * `wsl.exe -d` spawn would boot it. Checked on the requested path, before either touches it. A user
 * act for the distro passes. The leased running read costs no subprocess per call.
 */
export async function assertBundledRipgrepRootDistroRunning(
  rootPath: string,
  store: RuntimeStore
): Promise<void> {
  const blocked = await blockedWslDistroForPath(
    rootPath,
    getLocalGitOptionsForRegisteredWorktree(store, rootPath, rootPath).wslDistro
  )
  if (blocked?.state === 'stopped') {
    // Retrying the listing is background too, so the hint names the act that starts it.
    throw new WslDistroStoppedError(blocked.distro, { retryStartsIt: false })
  }
  if (blocked) {
    throw new WslDistroUnverifiableError(blocked.distro)
  }
}
