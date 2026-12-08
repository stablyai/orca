import { getLocalProjectExecutionRuntimeContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { CLIENT_PLATFORM } from '@/lib/workspace/creation/new-workspace'
import {
  parseWslUncPath,
  windowsDrivePathToLinux
} from '../../../../../../shared/file-access/wsl-paths'
import type { useAppStore } from '@/store/index'

export function isWorktreeUsingLocalWslRuntime(
  state: ReturnType<typeof useAppStore.getState>,
  worktreeId: string
): boolean {
  const projectRuntime = getLocalProjectExecutionRuntimeContext(state, worktreeId, CLIENT_PLATFORM)
  if (projectRuntime?.status === 'repair-required') {
    return projectRuntime.repair.preferredRuntime.kind === 'wsl'
  }
  return projectRuntime?.status === 'resolved' && projectRuntime.runtime.kind === 'wsl'
}

export function toLocalWslDropPath(path: string): string {
  const wslUnc = parseWslUncPath(path)
  if (wslUnc) {
    return wslUnc.linuxPath
  }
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
