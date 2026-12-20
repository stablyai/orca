import { markHydratedBrowserPageHandles } from '../hosts/browser-initialization-presentation-ownership'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import type { BrowserSlice, BrowserSliceGet, BrowserSliceSet } from '../browser-slice-contract'
import { addAdditionalValidWorkspaceKeys } from '@/lib/workspace/persistence/workspace-session-hydration-keys'
import { buildValidWorktreeIdsForSessionHydration } from '../../../../../../shared/worktree/catalog/degraded-repo-worktree-validity'
import { destroyWorkspaceWebviews } from '../cleanup/browser-webview-cleanup'
import { projectHydratedBrowserSession } from './browser-hydration-state'
import { mergeScopedBrowserHydration } from './browser-hydration-scoped-merge'
import { ensureBrowserClientHostsForRestoredPages } from '@/runtime/browser/client-hosting/restored-client-hosted-browser-host-attach'

import { selectFolderWorkspaces } from '../../../workspaces/catalog/workspace-record-fields'
import { noteDesktopCreatedServerTab } from '@/store/workspace-layout/frames/desktop-created-server-tabs'
import { serverLayoutApplyRoute } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'

export function createBrowserHydrationActions(
  set: BrowserSliceSet,
  get: BrowserSliceGet
): Pick<BrowserSlice, 'hydrateBrowserSession'> {
  return {
    hydrateBrowserSession: (session, options) => {
      const persistedTabsByWorktree = session.browserTabsByWorktree ?? {}
      const replaceKeys = options?.replaceWorkspaceKeys
        ? new Set(options.replaceWorkspaceKeys)
        : null
      const currentState = get()
      const validWorktreeIdsForCleanup = buildValidWorktreeIdsForSessionHydration(
        currentState,
        Object.keys(persistedTabsByWorktree)
      )
      validWorktreeIdsForCleanup.add(FLOATING_TERMINAL_WORKTREE_ID)
      for (const workspace of selectFolderWorkspaces(currentState)) {
        validWorktreeIdsForCleanup.add(folderWorkspaceKey(workspace.id))
      }
      addAdditionalValidWorkspaceKeys(validWorktreeIdsForCleanup, options)

      // Why: destroy dropped workspaces' webviews before the pure reducer; no-op today (boot registry empty), defends future re-hydration callers.
      const liveHostedTabIds = new Set<string>()
      const droppedWorkspaceIds: string[] = []
      if (replaceKeys) {
        for (const worktreeId of replaceKeys) {
          const environmentId = runtimeEnvironmentIdUnlessTwin(currentState, worktreeId)
          const frameDrawn = environmentId && serverLayoutApplyRoute(environmentId, worktreeId)
          const nextTabIds = new Set((persistedTabsByWorktree[worktreeId] ?? []).map((t) => t.id))
          for (const existingTab of currentState.browserTabsByWorktree[worktreeId] ?? []) {
            // The session skips hosted tabs. Keep the ones already drawn by the paired server.
            if (frameDrawn && existingTab.clientHost && !existingTab.clientHost.desktopOnly) {
              liveHostedTabIds.add(existingTab.id)
            } else if (!nextTabIds.has(existingTab.id)) {
              droppedWorkspaceIds.push(existingTab.id)
            }
          }
        }
      } else {
        for (const [worktreeId, tabs] of Object.entries(persistedTabsByWorktree)) {
          if (!validWorktreeIdsForCleanup.has(worktreeId)) {
            for (const tab of tabs) {
              droppedWorkspaceIds.push(tab.id)
            }
          }
        }
      }
      for (const workspaceId of droppedWorkspaceIds) {
        destroyWorkspaceWebviews(currentState.browserPagesByWorkspace, workspaceId)
      }

      set((s) => {
        const validWorktreeIds = buildValidWorktreeIdsForSessionHydration(
          s,
          Object.keys(persistedTabsByWorktree)
        )
        validWorktreeIds.add(FLOATING_TERMINAL_WORKTREE_ID)
        for (const workspace of selectFolderWorkspaces(s)) {
          validWorktreeIds.add(folderWorkspaceKey(workspace.id))
        }
        addAdditionalValidWorkspaceKeys(validWorktreeIds, options)
        const projected = projectHydratedBrowserSession(s, session, validWorktreeIds, {
          // Saved by a server for its paired desktops: this window never draws them.
          skipsHostedTabs: true
        })
        const restored = replaceKeys
          ? mergeScopedBrowserHydration(s, projected, replaceKeys, liveHostedTabIds)
          : projected
        if (restored.remoteBrowserPageHandlesByPageId !== s.remoteBrowserPageHandlesByPageId) {
          markHydratedBrowserPageHandles(restored.remoteBrowserPageHandlesByPageId)
        }
        return restored
      })

      const state = get()
      // Seeded handles alone prove prior desktop hosting; attach is required for runtime to hand those pages back.
      void ensureBrowserClientHostsForRestoredPages(state)
      for (const [worktreeId, browserTabs] of Object.entries(state.browserTabsByWorktree)) {
        if (replaceKeys && !replaceKeys.has(worktreeId)) {
          continue
        }
        // Main's layout load gives a tabless record its tab; its frame draws it.
        const environmentId = runtimeEnvironmentIdUnlessTwin(state, worktreeId)
        if (!environmentId) {
          continue
        }
        const route = serverLayoutApplyRoute(environmentId, worktreeId)
        let redraw = false
        for (const bt of browserTabs) {
          const entry = (state.unifiedTabsByWorktree[worktreeId] ?? []).find(
            (t) => t.contentType === 'browser' && t.entityId === bt.id
          )
          if (route && liveHostedTabIds.has(bt.id)) {
            // A stale session can omit the server's row. A new local id cannot route tab moves.
            redraw ||= !entry || !route.serverTabId(entry.id)
          } else if (!entry) {
            state.createUnifiedTab(worktreeId, 'browser', {
              entityId: bt.id,
              label: bt.title,
              activate: false,
              recordInteraction: false
            })
          }
        }
        if (redraw && route) {
          // Keep restored desktop-only pages until the paired layout publishes their tab.
          const published = new Set(route.serverLayout?.()?.browserTabs.map((tab) => tab.id))
          for (const tab of browserTabs) {
            if (tab.clientHost?.desktopOnly && !published.has(tab.id)) {
              noteDesktopCreatedServerTab(environmentId, worktreeId, tab.id)
            }
          }
          route.redraw()
        }
      }
    }
  }
}
