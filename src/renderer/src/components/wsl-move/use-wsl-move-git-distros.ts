import { useMemo } from 'react'
import { getLocalRepoProjectExecutionRuntimeContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { getCachedLocalProjectRuntimeWslContext } from '@/runtime/hosts/preflight/local-preflight-context-cache'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { Repo } from '../../../../shared/repository/repo-types'
import { wslGitDistroOfRuntime } from '../../../../shared/execution-host/project-execution-runtime'
import { wslMappedDriveLetterOf } from './wsl-mapped-drive-share-store'

/** By repo id, the distro whose Git makes the worktrees of a drive-letter project with a Worktree
 *  location: the only ones whose move depends on it. */
export function useWslMoveGitDistros(
  repos: readonly Pick<Repo, 'id' | 'path' | 'worktreeBasePath'>[]
): ReadonlyMap<string, string> {
  // A string, so an unrelated settings or project change re-renders nothing.
  const found = useAppStoreFields(['repos', 'projects', 'settings'], (state) =>
    JSON.stringify(
      repos.flatMap(({ id, path, worktreeBasePath }) => {
        const distro =
          worktreeBasePath && wslMappedDriveLetterOf(path)
            ? wslGitDistroOfRuntime(
                getLocalRepoProjectExecutionRuntimeContext(
                  state,
                  id,
                  getRendererAppPlatform(),
                  getCachedLocalProjectRuntimeWslContext()
                )
              )
            : undefined
        return distro ? [[id, distro]] : []
      })
    )
  )
  return useMemo(() => new Map<string, string>(JSON.parse(found)), [found])
}
