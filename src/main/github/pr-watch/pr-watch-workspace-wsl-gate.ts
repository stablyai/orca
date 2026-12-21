import { blockedWslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import type { PRWatchWorkspace } from './pr-watch-types'

/** Resuming a chat's PR action is no user act (E9): a stopped distro defers it rather than settling it. */
export async function isPRWatchWorkspaceWslStopped(workspace: PRWatchWorkspace): Promise<boolean> {
  return (await blockedWslDistroForPath(workspace.checkoutPath, workspace.wslDistro)) !== null
}
