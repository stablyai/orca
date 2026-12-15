import { getLocalProjectExecutionRuntimeContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { CLIENT_PLATFORM } from '@/lib/workspace/creation/new-workspace'
import {
  parseWslUncPath,
  windowsDrivePathToLinux,
  wslUncPathToLinux
} from '../../../../../../shared/file-access/wsl-paths'
import type { useAppStore } from '@/store/index'

/** A local WSL drop target; `distro` is null when WSL is chosen but no distro is known yet. */
export type LocalWslDropTarget = { distro: string | null }

export function getLocalWslDropTarget(
  state: ReturnType<typeof useAppStore.getState>,
  worktreeId: string,
  worktreePath: string
): LocalWslDropTarget | null {
  // A UNC worktree's terminal runs in the distro that owns the path.
  const uncDistro = parseWslUncPath(worktreePath)?.distro
  if (uncDistro) {
    return { distro: uncDistro }
  }
  const projectRuntime = getLocalProjectExecutionRuntimeContext(state, worktreeId, CLIENT_PLATFORM)
  if (projectRuntime?.status === 'repair-required') {
    const preferred = projectRuntime.repair.preferredRuntime
    return preferred.kind === 'wsl' ? { distro: preferred.distro } : null
  }
  return projectRuntime?.status === 'resolved' && projectRuntime.runtime.kind === 'wsl'
    ? { distro: projectRuntime.runtime.distro }
    : null
}

export function toLocalWslDropPath(path: string, target: LocalWslDropTarget): string {
  if (parseWslUncPath(path)) {
    // Another distro's /home is a different file, so keep its UNC path as dropped.
    const linuxPath = target.distro ? wslUncPathToLinux(path, target.distro) : null
    return linuxPath ?? path
  }
  // Why: the sandboxed renderer has no `process`, so avoid toLinuxPath's platform check.
  const drivePath = windowsDrivePathToLinux(path)
  if (drivePath !== null) {
    return drivePath
  }
  // Why: a non-WSL UNC share has no /mnt mapping, so keep it as dropped.
  if (/^[\\/]{2}/.test(path)) {
    return path
  }
  return path.replace(/\\/g, '/')
}
