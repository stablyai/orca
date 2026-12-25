import { settleAllOrThrowFirst } from '../../../../../shared/concurrency/map-with-concurrency'
import { useAppStore } from '../../../store'
import { refreshRuntimeProjectWorktreesAndLineage } from './runtime-project-refresh-scheduler'

export async function refreshRuntimeSidebar(
  environmentId: string,
  { refreshGroups = false } = {}
): Promise<void> {
  const store = useAppStore.getState()
  const folders = refreshGroups
    ? store.fetchFolderWorkspaces({ runtimeEnvironmentId: environmentId, withGroups: true })
    : null
  const repos = store.fetchRuntimeEnvironmentRepos(environmentId, (loadedRepos) =>
    refreshRuntimeProjectWorktreesAndLineage(
      environmentId,
      loadedRepos,
      store.fetchWorktrees,
      store.fetchWorktreeLineage
    )
  )
  await (folders ? settleAllOrThrowFirst([folders, repos.then(() => undefined)]) : repos)
}
