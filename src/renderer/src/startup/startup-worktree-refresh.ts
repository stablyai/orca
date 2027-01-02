import type { StartupActions } from '../app-shell/startup/startup-actions-selector'
import { useAppStore } from '../store'
import { appStoreActions } from '../store/actions'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { showKnownLocalWorktrees } from '../store/slices/worktrees/listing/known-local-worktree-fetch'
import { purgeHydratedWorktrees } from '../store/slices/worktrees/listing/hydrated-worktree-purge'
import { refreshChangedNonRuntimeRepoWorktrees } from '../store/slices/worktrees/listing/changed-repo-worktree-listing'
import type { WorktreeRefreshResult } from '../store/slices/worktrees/listing/worktree-refresh-result'
import { timeRendererStartupStep } from './startup-diagnostics'
import { watchRelayVouchingMachines } from '../runtime/hosts/relayed-wsl-hosts/relayed-wsl-host-vouch-reload'

type WorktreeRefreshActions = Pick<
  StartupActions,
  | 'fetchAllWorktrees'
  | 'awaitOwnerWorktreeVisibilityDefaultsHydration'
  | 'fetchReposForAllHosts'
  | 'fetchFolderWorkspacesForAllHosts'
  | 'pruneLastVisitedTimestamps'
  | 'fetchWorktreeLineage'
>

export function finishStartupWorktreeHydration(results: readonly WorktreeRefreshResult[]): void {
  purgeHydratedWorktrees(useAppStore.setState, useAppStore.getState, results)
}

// Module-level: this outlives startup, and a closure made there would keep every scan result.
function reloadAllHostCatalogs(): void {
  void appStoreActions.fetchReposForAllHosts()
  void appStoreActions.fetchFolderWorkspacesForAllHosts({ withGroups: true })
}

export async function refreshStartupWorktrees(
  actions: WorktreeRefreshActions,
  isCancelled: () => boolean
): Promise<WorktreeRefreshResult[]> {
  const results: WorktreeRefreshResult[] = []
  if (isCancelled()) {
    return results
  }
  const refreshedHosts = new Set<ExecutionHostId>()
  const refreshHost = async (hostId: ExecutionHostId): Promise<void> => {
    if (isCancelled() || refreshedHosts.has(hostId)) {
      return
    }
    refreshedHosts.add(hostId)
    try {
      const refreshed = await timeRendererStartupStep(
        'host-worktree-refresh',
        () => actions.fetchAllWorktrees({ visibilityOwnerHostId: hostId, hydrationPurge: 'defer' }),
        { hostId }
      )
      results.push(...refreshed)
    } catch (err) {
      console.warn(`Startup worktree refresh failed for host ${hostId}:`, err)
    }
  }
  const scanRepos = useAppStore.getState().repos
  // The scan starts after the known rows land, so it compares against them like any later refresh.
  const localRefresh = showKnownLocalWorktrees(useAppStore.setState, useAppStore.getState).then(
    () => refreshHost('local')
  )
  let catalogsSucceeded = true
  try {
    const outcomes = await Promise.allSettled([
      timeRendererStartupStep('owner-visibility-defaults', () =>
        actions.awaitOwnerWorktreeVisibilityDefaultsHydration()
      ),
      timeRendererStartupStep('remote-catalog-refresh', () =>
        actions.fetchReposForAllHosts({
          // Each catalog installs its host's visibility policy before this callback.
          onHostLoaded: (hostId) => {
            if (hostId !== 'local') {
              return refreshHost(hostId)
            }
            if (!isCancelled()) {
              useAppStore.setState({ startupLocalProjectsRead: true })
            }
            return localRefresh
          }
        })
      ),
      timeRendererStartupStep('workspace-catalog-refresh', () =>
        actions.fetchFolderWorkspacesForAllHosts({ withGroups: true })
      ),
      localRefresh
    ])
    for (const outcome of outcomes) {
      if (outcome.status === 'rejected') {
        catalogsSucceeded = false
        console.warn('Startup workspace catalog refresh failed:', outcome.reason)
      }
    }
    if (!isCancelled()) {
      actions.pruneLastVisitedTimestamps()
    }
  } finally {
    if (!isCancelled()) {
      useAppStore.setState({ startupWorktreeRefreshCompleted: true })
      // Catch projects added or changed since the scan read its list.
      refreshChangedNonRuntimeRepoWorktrees(useAppStore.getState(), scanRepos)
    }
  }
  if (!isCancelled()) {
    // A paired machine that vouches for its WSL hosts only after this load lists them then.
    watchRelayVouchingMachines(reloadAllHostCatalogs)
    // Lineage decorates rows; it must not keep discovery feedback pending.
    // One lineage list per store: the focused store's full list, every other store's cross-machine links.
    void actions
      .fetchWorktreeLineage({ crossStoreHostIds: refreshedHosts })
      .catch((err: unknown) => {
        console.warn('Startup worktree lineage refresh failed:', err)
      })
  }
  return catalogsSucceeded ? results : []
}
