import { useEffect, useState } from 'react'
import { syncZoomCSSVar } from '@/app-shell/chrome/ui-zoom'
import { registerAgentStatusIpcBridge } from '@/app-shell/ipc-events/agent-status/agent-status-ipc-bridge'
import { registerProjectCatalogIpcBridge } from '@/app-shell/ipc-events/workspace-catalog/project-catalog-ipc-bridge'
import { createWorktreeEventRuntime } from '@/app-shell/ipc-events/workspace-catalog/worktree-event-runtime'
import { useStartupActions } from '@/app-shell/startup/use-app-startup-actions'
import { registerOrcaProfileAuthIpcBridge } from '@/components/orca-profiles/orca-profile-auth-ipc-bridge'
import { openAppStoreLayoutFrames } from '@/runtime/workspace-layout/frames/workspace-layout-frame-sync'
import {
  finishStartupWorktreeHydration,
  refreshStartupWorktrees
} from '@/startup/startup-worktree-refresh'
import { useAppStore } from '@/store/index'
import { seedPendingRuntimeRepoRemovals } from '@/store/repos/pending-runtime-repo-removals'

const drawsEveryWorkspace = () => () => true
const isRuntimeEnvironmentActive = () => false
const CATALOG_RETRY_MS = 5000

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
      receivesTerminalExits: false,
      onFlushed: () => {
        if (!layoutShown) {
          layoutShown = true
          statuses.recheckReady()
          setListed(true)
        }
      }
    })
    registerOrcaProfileAuthIpcBridge(unsubs)
    const worktreeRuntime = createWorktreeEventRuntime(unsubs, isRuntimeEnvironmentActive)
    registerProjectCatalogIpcBridge(
      unsubs,
      worktreeRuntime.worktreeChangeRefreshQueue,
      isRuntimeEnvironmentActive,
      () => {}
    )
    unsubs.push(
      window.api.settings.onChanged(
        () =>
          void actions
            .fetchSettings({ deferOwnerWorktreeVisibilityDefaults: true })
            .catch(reportReadFailure)
      ),
      window.api.ui.onStateChanged((ui) =>
        useAppStore.getState().hydratePersistedUI({ ...ui, activeView: 'terminal' }, 'sync')
      )
    )
    const readCatalog = async (): Promise<void> => {
      void actions.fetchOrcaProfiles()
      void actions.fetchKeybindings().catch(() => {})
      await actions.fetchSettings({ deferOwnerWorktreeVisibilityDefaults: true })
      // fetchSettings logs and resolves on failure; without settings the Activity-off close check never runs.
      if (useAppStore.getState().settings === null) {
        throw new Error('Settings are unread')
      }
      const persistedUI = await window.api.ui.get()
      if (disposed) {
        return
      }
      seedPendingRuntimeRepoRemovals(persistedUI.pendingRuntimeRepoRemovals)
      actions.hydratePersistedUI({ ...persistedUI, activeView: 'terminal' }, 'startup')
      syncZoomCSSVar()
      await actions.fetchReposForAllHosts({ remoteHosts: 'skip' })
      await actions.awaitLocalRepoCatalogSettlement()
      await actions.fetchProjectGroupsForAllHosts({ remoteHosts: 'skip' })
      await actions.fetchFolderWorkspacesForAllHosts({ remoteHosts: 'skip' })
      const results = await refreshStartupWorktrees(actions, () => disposed)
      if (disposed) {
        return
      }
      finishStartupWorktreeHydration(results)
      catalogRead = true
      frames.start()
      statuses.recheckReady()
    }
    unsubs.push(retryUntilRead(readCatalog))
    if (window.api.orcaProfiles?.initialManagedDevice === true) {
      unsubs.push(retryUntilRead(readManagedAuthStatus))
    }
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

async function readManagedAuthStatus(): Promise<void> {
  if ((await useAppStore.getState().fetchOrcaProfileAuthStatus('retry')) === null) {
    throw new Error('Managed sign-in status is unread')
  }
}

function reportReadFailure(error: unknown): void {
  console.error('[activity] could not read agents', error)
}

function retryUntilRead(read: () => Promise<void>): () => void {
  let stopped = false
  let retry: ReturnType<typeof setTimeout> | undefined
  const attempt = (): void => {
    read().catch((error: unknown) => {
      reportReadFailure(error)
      if (!stopped) {
        retry = setTimeout(attempt, CATALOG_RETRY_MS)
      }
    })
  }
  attempt()
  return () => {
    stopped = true
    clearTimeout(retry)
  }
}
