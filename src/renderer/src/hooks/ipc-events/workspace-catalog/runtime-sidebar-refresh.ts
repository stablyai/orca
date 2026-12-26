import { settleAllOrThrowFirst } from '../../../../../shared/concurrency/map-with-concurrency'
import { useAppStore } from '../../../store'
import { refreshRuntimeProjectWorktreesAndLineage } from './runtime-project-refresh-scheduler'

export async function refreshRuntimeSidebar(
  environmentId: string,
  { refreshGroups = false } = {}
): Promise<void> {
  const store = useAppStore.getState()
  const work: Promise<unknown>[] = [
    store.fetchRuntimeEnvironmentRepos(environmentId, (loadedRepos) =>
      refreshRuntimeProjectWorktreesAndLineage(
        environmentId,
        loadedRepos,
        store.fetchWorktrees,
        store.fetchWorktreeLineage
      )
    )
  ]
  if (refreshGroups) {
    work.push(
      store.fetchFolderWorkspaces({ runtimeEnvironmentId: environmentId, withGroups: true })
    )
  }
  await settleAllOrThrowFirst(work)
}
