import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { TabsSlice, TabsSliceGet, TabsSliceSet } from './tabs-slice-contract'
import { addAdditionalValidWorkspaceKeys } from '@/lib/workspace/persistence/workspace-session-hydration-keys'
import {
  buildValidWorktreeIdsForSessionHydration,
  collectPersistedWorktreeIdsForSessionHydration
} from '../../../../../shared/worktree/catalog/degraded-repo-worktree-validity'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { buildHydratedTabState, type RestoredTerminalTitleChange } from './tabs-hydration'
import { projectWorktreeTabModelReconciliation } from './tabs-reconciliation'
import { selectFolderWorkspaces } from '../../workspaces/catalog/workspace-record-fields'
import { markFullResync } from '../../record-transitions/keyed-record-transitions'
import { markPatchFullResync } from '../../workspace-layout/seam-record-fields'
import type { AppState } from '../../types'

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

function getRestoredLocalTerminalTitleChanges(
  state: AppState,
  session: WorkspaceSessionState,
  worktreeId: string
): ReadonlyMap<string, RestoredTerminalTitleChange> | undefined {
  const savedRows = session.tabsByWorktree[worktreeId]
  const restoredRows = state.tabsByWorktree[worktreeId]
  if (!savedRows?.length || !restoredRows?.length) {
    return undefined
  }
  const savedTitles = new Map(savedRows.map((row) => [row.id, row.title]))
  const changes = new Map<string, RestoredTerminalTitleChange>()
  for (const row of restoredRows) {
    const before = savedTitles.get(row.id)
    if (row.restoredFromSession && before !== undefined && before !== row.title) {
      changes.set(row.id, { before, after: row.title })
    }
  }
  if (
    changes.size === 0 ||
    state.restoredRuntimeHostIdByWorkspaceSessionKey[worktreeId] ||
    getResolvedExecutionHostIdForWorktree(state, worktreeId) !== LOCAL_EXECUTION_HOST_ID
  ) {
    return undefined
  }
  return changes
}
export function createTabsSessionActions(
  set: TabsSliceSet,
  get: TabsSliceGet
): Pick<TabsSlice, 'reconcileWorktreeTabModel' | 'hydrateTabsSession'> {
  return {
    reconcileWorktreeTabModel: (worktreeId) => {
      const reconciliation = projectWorktreeTabModelReconciliation(get(), worktreeId)
      // Return counts only; main's frames draw the tab bar.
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
        new Set(options?.wslMovedChatWorkspaceKeys),
        false,
        options?.replaceWorkspaceKeys
          ? undefined
          : (worktreeId) => getRestoredLocalTerminalTitleChanges(state, session, worktreeId)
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
