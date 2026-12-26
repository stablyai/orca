import { useMemo } from 'react'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import type { WslMappedDrive } from '../../../../shared/wsl-move/wsl-mapped-drive-paths'
import { wslMoveRepoPaths } from '../../../../shared/wsl-move/wsl-move-repo-folders'
import { useWslMappedDriveShares, wslMappedDriveLetterOf } from './wsl-mapped-drive-share-store'
import type { WslBridgeMovePromptInput } from './wsl-bridge-move-prompt-eligibility'
import { wslMoveLocalProjectPaths } from './wsl-move-scope-rows'

/**
 * The mapped drives any folder of a local project sits on, as last answered: one that maps into
 * the distro doesn't keep its project here.
 */
export function useWslMoveProjectDrives(
  repos: WslBridgeMovePromptInput['repos'],
  folders: WslBridgeMovePromptInput['folders'] | null | undefined
): WslMappedDrive[] {
  const letters = useMemo(() => {
    const local = repos.filter((repo) => getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID)
    return [
      ...new Set(
        [
          ...wslMoveLocalProjectPaths({ repos, folders: folders ?? [] }),
          ...local.flatMap((repo) => wslMoveRepoPaths(repo))
        ].flatMap((path) => wslMappedDriveLetterOf(path) ?? [])
      )
    ]
  }, [repos, folders])
  const shares = useWslMappedDriveShares(letters)
  return useMemo(
    () => [...shares].flatMap(([letter, share]) => (share ? [{ letter, share }] : [])),
    [shares]
  )
}
