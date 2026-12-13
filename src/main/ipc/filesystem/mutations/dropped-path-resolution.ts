import { parseWslPath } from '../../../wsl/filesystem/unc-path-access'
import {
  DEFAULT_WSL_AUTOMOUNT_ROOT,
  wslAutomountRootFor
} from '../../../wsl/filesystem/wsl-automount-roots'
import { windowsDrivePathToLinux } from '../../../../shared/file-access/wsl-paths'

export function resolveLocalDroppedPathsForAgent(paths: string[], worktreePath: string): string[] {
  // Local WSL shells need dropped Windows paths rewritten into their Linux namespace.
  const targetWsl = parseWslPath(worktreePath)
  return targetWsl
    ? paths.map((droppedPath) => resolveDroppedPathForTargetWsl(droppedPath, targetWsl.distro))
    : paths
}

function resolveDroppedPathForTargetWsl(droppedPath: string, targetDistro: string): string {
  const droppedWsl = parseWslPath(droppedPath)
  if (droppedWsl) {
    // Rewrite UNC paths only for their owning distro; another distro would receive a plausible wrong path.
    return isSameWslDistro(droppedWsl.distro, targetDistro) ? droppedWsl.linuxPath : droppedPath
  }
  const drivePath = windowsDrivePathToLinux(droppedPath)
  // Why: a distro with a custom `[automount] root` has no /mnt/<drive>, so use the root it reported.
  return drivePath === null
    ? droppedPath
    : wslAutomountRootFor(targetDistro) + drivePath.slice(DEFAULT_WSL_AUTOMOUNT_ROOT.length)
}

function isSameWslDistro(left: string, right: string): boolean {
  return left.localeCompare(right, 'en', { sensitivity: 'accent' }) === 0
}
