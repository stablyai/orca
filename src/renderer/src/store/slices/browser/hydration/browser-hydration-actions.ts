import { markHydratedBrowserPageHandles } from '../hosts/browser-initialization-presentation-ownership'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import type { BrowserSlice } from '../browser-slice-contract'
import { addAdditionalValidWorkspaceKeys } from '@/lib/workspace/persistence/workspace-session-hydration-keys'
import { buildValidWorktreeIdsForSessionHydration } from '../../../../../../shared/worktree/catalog/degraded-repo-worktree-validity'
import { destroyWorkspaceWebviews } from '../cleanup/browser-webview-cleanup'
import { projectHydratedBrowserSession } from './browser-hydration-state'
import {
  liveHostedBrowserTabIds,
  mergeScopedBrowserHydration
} from './browser-hydration-scoped-merge'
import { ensureBrowserClientHostsForRestoredPages } from '@/runtime/browser/client-hosting/restored-client-hosted-browser-host-attach'

import { selectFolderWorkspaces } from '../../../workspaces/catalog/workspace-record-fields'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import type { AppStoreGet, AppStoreSet } from '../../../types'

export function createBrowserHydrationActions(
  set: AppStoreSet,
  get: AppStoreGet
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
      const liveHostedTabIds = liveHostedBrowserTabIds(currentState, replaceKeys)
      const droppedWorkspaceIds: string[] = []
      if (replaceKeys) {
        for (const worktreeId of replaceKeys) {
          const nextTabIds = new Set((persistedTabsByWorktree[worktreeId] ?? []).map((t) => t.id))
          for (const existingTab of currentState.browserTabsByWorktree[worktreeId] ?? []) {
            if (!liveHostedTabIds.has(existingTab.id) && !nextTabIds.has(existingTab.id)) {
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
        if (!runtimeEnvironmentIdUnlessTwin(state, worktreeId)) {
          continue
        }
        for (const bt of browserTabs) {
          const exists = (state.unifiedTabsByWorktree[worktreeId] ?? []).some(
            (t) => t.contentType === 'browser' && t.entityId === bt.id
          )
          if (!exists) {
            state.createUnifiedTab(worktreeId, 'browser', {
              entityId: bt.id,
              label: bt.title,
              activate: false,
              recordInteraction: false,
              // Why: replay of a layout that already existed — restoring must not rearrange it.
              placementFixed: true
            })
          }
        }
      }
    }
  }
}
