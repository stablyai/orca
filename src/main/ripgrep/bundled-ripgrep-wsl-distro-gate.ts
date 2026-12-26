import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { getLocalGitOptionsForRegisteredWorktree } from '../workspaces/execution-host/local-worktree-runtime-options'
import {
  blockedWslDistroForPath,
  WslBridgeOfflineError,
  WslDistroStoppedError,
  WslDistroUnverifiableError
} from '../wsl/filesystem/wsl-unc-access-gate'
import { resolveBundledRipgrepWslRouting } from './bundled-ripgrep-wsl-routing'

/**
 * Refuses an rg listing or search of `rootPath` while a WSL distro it would touch isn't confirmed
 * running. Opening a menu, palette or search box is not a start. The root's own distro (UNC or
 * mapped drive: its realpath and reads go over 9P) and the distro rg is routed into both count; a
 * drive root that rg reads on the host leaves the project's runtime distro alone. Checked on the
 * requested path, before realpath or spawn. A user act for the distro passes. The leased running
 * read costs no subprocess per call.
 */
export async function assertBundledRipgrepRootDistroRunning(
  rootPath: string,
  store: RuntimeStore,
  options: { followSymlinks?: boolean } = {}
): Promise<void> {
  const { wslDistro: routedDistro } = resolveBundledRipgrepWslRouting(
    rootPath,
    getLocalGitOptionsForRegisteredWorktree(store, rootPath, rootPath).wslDistro,
    options
  )
  const blocked = await blockedWslDistroForPath(rootPath, routedDistro)
  if (blocked?.state === 'offline') {
    // Quick open and search in an offline bridge project: Move or Remove, never "retry".
    throw new WslBridgeOfflineError(blocked.distro, blocked.drive, blocked.driveProject)
  }
  if (blocked?.state === 'stopped') {
    // Retrying the listing is background too, so the hint names the act that starts it.
    throw new WslDistroStoppedError(blocked.distro, { retryStartsIt: false })
  }
  if (blocked) {
    throw new WslDistroUnverifiableError(blocked.distro)
  }
}
