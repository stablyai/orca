import { useAppStore } from '@/store/index'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'
import { wslHostMovableDistroOfPath } from '../../../../../../shared/file-access/wsl-paths'
import { resolveWslMappedDrivePath } from './wsl-mapped-drive-path'

/** An add of a folder saved on this computer opens that project, so it is never held back. */
export function isSavedLocalProject(...paths: (string | null)[]): boolean {
  const keys = paths.flatMap((path) => (path ? [normalizeRuntimePathForComparison(path)] : []))
  return useAppStore
    .getState()
    .repos.some(
      (repo) =>
        getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID &&
        keys.includes(normalizeRuntimePathForComparison(repo.path))
    )
}

/** The picked folders this computer can add; while the bridge is offline, none new in a distro. */
export async function foldersAddableHere(paths: readonly string[]): Promise<readonly string[]> {
  if (!useAppStore.getState().wslBridgeOffline) {
    return paths
  }
  const addable = await Promise.all(
    paths.map(async (path) => {
      const sharePath = await resolveWslMappedDrivePath(path)
      return !wslHostMovableDistroOfPath(sharePath ?? path) || isSavedLocalProject(path, sharePath)
    })
  )
  return paths.filter((_, index) => addable[index])
}
