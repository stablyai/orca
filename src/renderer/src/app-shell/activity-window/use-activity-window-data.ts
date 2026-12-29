import { useEffect, useState } from 'react'
import { syncZoomCSSVar } from '@/app-shell/chrome/ui-zoom'
import { registerAgentStatusIpcBridge } from '@/app-shell/ipc-events/agent-status/agent-status-ipc-bridge'
import { useStartupActions } from '@/app-shell/startup/use-app-startup-actions'
import { openAppStoreLayoutFrames } from '@/runtime/workspace-layout/frames/workspace-layout-frame-sync'
import {
  finishStartupWorktreeHydration,
  refreshStartupWorktrees
} from '@/startup/startup-worktree-refresh'
import { useAppStore } from '@/store/index'
import { seedPendingRuntimeRepoRemovals } from '@/store/repos/pending-runtime-repo-removals'

const drawsEveryWorkspace = () => () => true

export function useActivityWindowData(): boolean {
  const actions = useStartupActions()
  const [listed, setListed] = useState(false)
  useEffect(() => {
    let disposed = false
    let catalogRead = false
    let layoutShown = false
    const unsubs: (() => void)[] = []
    const statuses = registerAgentStatusIpcBridge(unsubs, () => catalogRead && layoutShown)
    const frames = openAppStoreLayoutFrames({
      target: { kind: 'local' },
      draws: drawsEveryWorkspace,
      onFlushed: () => {
        if (!layoutShown) {
          layoutShown = true
          statuses.recheckReady()
          setListed(true)
        }
      }
    })
    const readCatalog = async (): Promise<void> => {
      await actions.fetchReposForAllHosts({ remoteHosts: 'skip' })
      await actions.awaitLocalRepoCatalogSettlement()
      await actions.fetchProjectGroupsForAllHosts({ remoteHosts: 'skip' })
      await actions.fetchFolderWorkspacesForAllHosts({ remoteHosts: 'skip' })
      const results = await refreshStartupWorktrees(actions, () => disposed)
      if (!disposed) {
        finishStartupWorktreeHydration(results)
      }
    }
    unsubs.push(
      window.api.settings.onChanged(
        () =>
          void actions
            .fetchSettings({ deferOwnerWorktreeVisibilityDefaults: true })
            .catch(reportReadFailure)
      ),
      window.api.ui.onStateChanged((ui) =>
        useAppStore.getState().hydratePersistedUI({ ...ui, activeView: 'terminal' }, 'sync')
      ),
      window.api.repos.onChanged(() => void readCatalog().catch(reportReadFailure)),
      window.api.worktrees.onChanged(
        () => void actions.fetchAllWorktrees().catch(reportReadFailure)
      )
    )
    void (async () => {
      void actions.fetchOrcaProfiles()
      void actions.fetchKeybindings().catch(() => {})
      await actions.fetchSettings({ deferOwnerWorktreeVisibilityDefaults: true })
      const persistedUI = await window.api.ui.get()
      if (disposed) {
        return
      }
      seedPendingRuntimeRepoRemovals(persistedUI.pendingRuntimeRepoRemovals)
      actions.hydratePersistedUI({ ...persistedUI, activeView: 'terminal' }, 'startup')
      syncZoomCSSVar()
      await readCatalog()
      if (!disposed) {
        catalogRead = true
        frames.start()
        statuses.recheckReady()
      }
    })().catch(reportReadFailure)
    return () => {
      disposed = true
      frames.close()
      statuses.disposeAsyncState()
      statuses.unsubscribeStore()
      unsubs.forEach((unsubscribe) => unsubscribe())
    }
  }, [actions])
  return listed
}

function reportReadFailure(error: unknown): void {
  console.error('[activity] could not read agents', error)
}
