import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { TabsSlice, TabsSliceGet, TabsSliceSet } from './tabs-slice-contract'
import { addAdditionalValidWorkspaceKeys } from '@/lib/workspace/persistence/workspace-session-hydration-keys'
import {
  buildValidWorktreeIdsForSessionHydration,
  collectPersistedWorktreeIdsForSessionHydration
} from '../../../../../shared/worktree/catalog/degraded-repo-worktree-validity'
import { buildHydratedTabState } from './tabs-hydration'
import { projectWorktreeTabModelReconciliation } from './tabs-reconciliation'
import { selectFolderWorkspaces } from '../../workspaces/catalog/workspace-record-fields'
import { markFullResync } from '../../record-transitions/keyed-record-transitions'
import { markPatchFullResync } from '../../workspace-layout/seam-record-fields'

// Cold path: scoped hydration rebuilds the selected workspaces' entries from the session snapshot.
function replaceWorkspaceRecordKeys<V>(
  current: Record<string, V>,
  hydrated: Record<string, V>,
  workspaceKeys: ReadonlySet<string>
): Record<string, V> {
  return markFullResync(
    {
      ...Object.fromEntries(Object.entries(current).filter(([key]) => !workspaceKeys.has(key))),
      ...Object.fromEntries(Object.entries(hydrated).filter(([key]) => workspaceKeys.has(key)))
    },
    'hydration'
  )
}

export function createTabsSessionActions(
  set: TabsSliceSet,
  get: TabsSliceGet
): Pick<
  TabsSlice,
  'reconcileWorktreeTabModel' | 'reconcileWorktreeTabModels' | 'hydrateTabsSession'
> {
  return {
    reconcileWorktreeTabModels: (_worktreeIds) => {
      // Main's frames draw the tab bar, so reconcile writes no structure of its own.
    },

    reconcileWorktreeTabModel: (worktreeId) => {
      const reconciliation = projectWorktreeTabModelReconciliation(get(), worktreeId)
      // Switch point: the counts only; main's frames draw the tab bar.
      return {
        renderableTabCount: reconciliation.renderableTabCount,
        activeRenderableTabId: reconciliation.activeRenderableTabId
      }
    },

    hydrateTabsSession: (session, options) => {
      const state = get()
      const persistedWorktreeIds = collectPersistedWorktreeIdsForSessionHydration(session)
      const validWorktreeIds = buildValidWorktreeIdsForSessionHydration(state, persistedWorktreeIds)
      validWorktreeIds.add(FLOATING_TERMINAL_WORKTREE_ID)
      for (const workspace of selectFolderWorkspaces(state)) {
        validWorktreeIds.add(folderWorkspaceKey(workspace.id))
      }
      addAdditionalValidWorkspaceKeys(validWorktreeIds, options)
      const hydrated = buildHydratedTabState(
        session,
        validWorktreeIds,
        undefined,
        new Set(options?.wslMovedChatWorkspaceKeys)
      )
      if (!options?.replaceWorkspaceKeys) {
        // Cold path: a full session hydration rebuilds every workspace's tab state.
        set(markPatchFullResync(hydrated, 'hydration'))
        return
      }
      const replaceWorkspaceKeys = new Set(options.replaceWorkspaceKeys)
      set((current) => ({
        unifiedTabsByWorktree: replaceWorkspaceRecordKeys(
          current.unifiedTabsByWorktree,
          hydrated.unifiedTabsByWorktree,
          replaceWorkspaceKeys
        ),
        groupsByWorktree: replaceWorkspaceRecordKeys(
          current.groupsByWorktree,
          hydrated.groupsByWorktree,
          replaceWorkspaceKeys
        ),
        activeGroupIdByWorktree: replaceWorkspaceRecordKeys(
          current.activeGroupIdByWorktree,
          hydrated.activeGroupIdByWorktree,
          replaceWorkspaceKeys
        ),
        layoutByWorktree: replaceWorkspaceRecordKeys(
          current.layoutByWorktree,
          hydrated.layoutByWorktree,
          replaceWorkspaceKeys
        )
      }))
    }
  }
}
