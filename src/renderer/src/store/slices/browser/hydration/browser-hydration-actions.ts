import type { WorkspaceSessionState } from '../../../../../../shared/workspace-session/workspace-session-state-types'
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
import { frameDrawnServerWorkspaceIds } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'

// Frames omit unsent notes. Restore only those of pages that still belong here.
function restoreMissingNotes(
  state: BrowserSlice,
  session: WorkspaceSessionState,
  tabs: BrowserSlice['browserTabsByWorktree'][string],
  missing: BrowserSlice['browserAnnotationsByPageId']
): void {
  for (const tab of tabs) {
    const pages = session.browserPagesByWorkspace?.[tab.id]
    if (!pages?.some((page) => page.annotations?.length)) {
      continue
    }
    const live = new Set(state.browserPagesByWorkspace[tab.id]?.map((page) => page.id))
    for (const { id, annotations } of pages) {
      if (annotations?.length && live.has(id) && !(id in state.browserAnnotationsByPageId)) {
        missing[id] = annotations
      }
    }
  }
}

export function createBrowserHydrationActions(
  set: BrowserSliceSet,
  get: BrowserSliceGet
): Pick<BrowserSlice, 'hydrateBrowserSession'> {
  return {
    hydrateBrowserSession: (session, options) => {
      const persistedTabsByWorktree = session.browserTabsByWorktree ?? {}
      const scopedKeys = options?.replaceWorkspaceKeys
        ? new Set(options.replaceWorkspaceKeys)
        : null
      const currentState = get()
      const replaceKeys = scopedKeys && new Set(scopedKeys)
      const missingNotes: typeof currentState.browserAnnotationsByPageId = {}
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
      const droppedWorkspaceIds: string[] = []
      if (replaceKeys) {
        for (const worktreeId of replaceKeys) {
          // The session omits hosted pages. Keep the browser records this server already drew.
          const tabs = currentState.browserTabsByWorktree[worktreeId] ?? []
          if (tabs.some((tab) => tab.clientHost)) {
            const environmentId = runtimeEnvironmentIdUnlessTwin(currentState, worktreeId)
            if (environmentId && frameDrawnServerWorkspaceIds(environmentId)?.has(worktreeId)) {
              restoreMissingNotes(currentState, session, tabs, missingNotes)
              replaceKeys.delete(worktreeId)
              continue
            }
          }
          const nextTabIds = new Set((persistedTabsByWorktree[worktreeId] ?? []).map((t) => t.id))
          for (const existingTab of tabs) {
            if (!nextTabIds.has(existingTab.id)) {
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
          ? mergeScopedBrowserHydration(s, projected, replaceKeys)
          : projected
        Object.assign(restored.browserAnnotationsByPageId, missingNotes)
        if (restored.remoteBrowserPageHandlesByPageId !== s.remoteBrowserPageHandlesByPageId) {
          markHydratedBrowserPageHandles(restored.remoteBrowserPageHandlesByPageId)
        }
        return restored
      })

      const state = get()
      // Seeded handles alone prove prior desktop hosting; attach is required for runtime to hand those pages back.
      void ensureBrowserClientHostsForRestoredPages(state)
      for (const [worktreeId, browserTabs] of Object.entries(state.browserTabsByWorktree)) {
        if (scopedKeys && !scopedKeys.has(worktreeId)) {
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
              recordInteraction: false
            })
          }
        }
      }
    }
  }
}
