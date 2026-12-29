import { useEffect } from 'react'
import { syncZoomCSSVar } from '@/app-shell/chrome/ui-zoom'
import { useStartupActions } from '@/app-shell/startup/use-app-startup-actions'
import {
  finishStartupWorktreeHydration,
  refreshStartupWorktrees
} from '@/startup/startup-worktree-refresh'
import { seedPendingRuntimeRepoRemovals } from '@/store/repos/pending-runtime-repo-removals'

export function useActivityWindowHydration(): void {
  const actions = useStartupActions()
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        void actions.fetchOrcaProfiles()
        void actions.fetchKeybindings().catch(() => {})
        await actions.fetchSettings({ deferOwnerWorktreeVisibilityDefaults: true })
        const persistedUI = await window.api.ui.get()
        if (cancelled) {
          return
        }
        seedPendingRuntimeRepoRemovals(persistedUI.pendingRuntimeRepoRemovals)
        actions.hydratePersistedUI({ ...persistedUI, activeView: 'terminal' }, 'startup')
        syncZoomCSSVar()
        await actions.fetchReposForAllHosts({ remoteHosts: 'skip' })
        await actions.awaitLocalRepoCatalogSettlement()
        await actions.fetchProjectGroupsForAllHosts({ remoteHosts: 'skip' })
        await actions.fetchFolderWorkspacesForAllHosts({ remoteHosts: 'skip' })
        const results = await refreshStartupWorktrees(actions, () => cancelled)
        if (!cancelled) {
          finishStartupWorktreeHydration(results)
        }
      } catch (error) {
        console.error('[activity] startup read failed', error)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [actions])
}
