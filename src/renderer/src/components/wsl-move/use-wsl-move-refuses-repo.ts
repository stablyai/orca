/** Whether a move would refuse a project as it is now, from what this window holds; main rechecks. */
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { Repo } from '../../../../shared/repository/repo-types'
import { wslMoveSourcePathToLinux } from '../../../../shared/wsl-move/wsl-mapped-drive-paths'
import {
  wslMoveOutsideFolders,
  wslMoveRepoPaths
} from '../../../../shared/wsl-move/wsl-move-repo-folders'
import { useWslMoveGitDistros } from './use-wsl-move-git-distros'
import { useWslMappedDriveShares, wslMappedDriveLetterOf } from './wsl-mapped-drive-share-store'
import { wslMoveLeftOutStep } from './wsl-move-left-out-project'

/** A null repo asks nothing and is never refused. */
export function useWslMoveRefusesRepo(repo: Repo | null, distro: string): boolean {
  const letters = repo
    ? [...new Set(wslMoveRepoPaths(repo).flatMap((path) => wslMappedDriveLetterOf(path) ?? []))]
    : []
  const mappedDrives = [...useWslMappedDriveShares(letters)].flatMap(([letter, share]) =>
    share ? [{ letter, share }] : []
  )
  const gitDistros = useWslMoveGitDistros(repo ? [repo] : [])
  const hostPath = repo ? wslMoveSourcePathToLinux(repo.path, distro, mappedDrives) : null
  const alreadyOnHost = useAppStoreFields(
    ['repos', 'folderWorkspaces', 'runtimeEnvironments'],
    (s) =>
      repo !== null &&
      hostPath !== null &&
      wslMoveLeftOutStep(s, { kind: 'repo', id: repo.id, hostPath, onHost: false }, distro) ===
        'remove'
  )
  return (
    alreadyOnHost ||
    // Its own drive's share isn't known yet, so nothing says where its folders are.
    (repo !== null &&
      hostPath !== null &&
      wslMoveOutsideFolders(repo, distro, mappedDrives, gitDistros.get(repo.id)) !== null)
  )
}
