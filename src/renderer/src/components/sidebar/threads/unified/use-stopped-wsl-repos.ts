import { selectRepoStoppedWslHostDistro } from '@/components/sidebar/worktree-list/rows/repo-wsl-hosts-turned-off'
import { useShallow } from '@/store/shallow'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { selectDetectedWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'

/** The projects whose WSL distro is stopped, on their WSL host or opened from this computer. */
export function useStoppedWslRepos(repos: readonly Repo[]): readonly Repo[] {
  return useAppStoreFields(
    ['detectedWorktreesByRepo', 'runtimeEnvironments', 'wslHostStatuses'],
    useShallow((state) =>
      repos.filter((repo) => {
        if (getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
          return selectRepoStoppedWslHostDistro(state, repo) !== null
        }
        const detected = selectDetectedWorktreesByRepo(state)[repo.id]
        return Boolean(detected && !detected.authoritative && detected.wslDistroStopped)
      })
    )
  )
}
