import { settleAllOrThrowFirst } from '../../../../../shared/concurrency/map-with-concurrency'
import { useAppStore } from '../../../store'
import { refreshRuntimeProjectWorktreesAndLineage } from './runtime-project-refresh-scheduler'

export async function refreshRuntimeSidebar(
  environmentId: string,
  { refreshGroups = false, shareRuntimeScans = false } = {}
): Promise<void> {
  const store = useAppStore.getState()
  const owner = { runtimeEnvironmentId: environmentId }
  const work: Promise<unknown>[] = [
    store.fetchRuntimeEnvironmentRepos(environmentId, (loadedRepos) =>
      refreshRuntimeProjectWorktreesAndLineage(
        environmentId,
        loadedRepos,
        store.fetchWorktrees,
        store.fetchWorktreeLineage,
        undefined,
        shareRuntimeScans
      )
    )
  ]
  if (refreshGroups) {
    work.push(store.fetchProjectGroups(owner), store.fetchFolderWorkspaces(owner))
  }
  await settleAllOrThrowFirst(work)
}
