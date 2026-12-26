import { useAppStore } from '@/store/index'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'
import { wslHostMovableDistroOfPath } from '../../../../../../shared/file-access/wsl-paths'
import { wslMappedDrivePathToShare } from '../../../../../../shared/wsl-move/wsl-mapped-drive-share-path'
import {
  readWslMappedDriveShare,
  wslMappedDriveLetterOf
} from '@/components/wsl-move/wsl-mapped-drive-share-store'
import { resolveWslMappedDrivePath } from './wsl-mapped-drive-path'

/** An add of a folder saved on this computer opens that project, so it is never held back. */
export function isSavedLocalProject(...paths: (string | null)[]): boolean {
  const keys = paths.flatMap((path) => (path ? [normalizeRuntimePathForComparison(path)] : []))
  return useAppStore
    .getState()
    .repos.some(
      (repo) =>
        getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID &&
        [repo.path, mappedSharePathOf(repo.path)].some(
          (saved) => saved !== null && keys.includes(normalizeRuntimePathForComparison(saved))
        )
    )
}

/** The share spelling of a project saved on a mapped drive, as last answered. */
function mappedSharePathOf(path: string): string | null {
  const letter = wslMappedDriveLetterOf(path)
  const share = readWslMappedDriveShare(path)
  return letter && share ? wslMappedDrivePathToShare(path, { letter, share }) : null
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
