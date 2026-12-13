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
import {
  createWorktreeTabModelReconciliationBatch,
  finishReconciliationDrafts
} from './tabs-reconciliation-batch'
import type { AppState } from '../../types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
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

/** Fold in workspace order so shared unread/orphan maps see prior patches; defer only the store write and subscriber notifications. */
function projectWorktreeTabModelReconciliations(
  state: AppState,
  worktreeIds: readonly string[]
): Partial<AppState> {
  const batch = createWorktreeTabModelReconciliationBatch(state)
  // Private working copy so batch-owned maps can be written in place.
  const working = { ...state }
  const merged: Partial<AppState> = {}
  for (const worktreeId of worktreeIds) {
    const { patch } = projectWorktreeTabModelReconciliation(working, worktreeId, batch)
    if (Object.keys(patch).length === 0) {
      continue
    }
    Object.assign(merged, patch)
    Object.assign(working, patch)
  }
  // The fold's drafts finish once, after every workspace has written its entries.
  return Object.assign(merged, finishReconciliationDrafts(batch.drafts, batch.writtenDraftFields))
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
): Pick<
  TabsSlice,
  'reconcileWorktreeTabModel' | 'reconcileWorktreeTabModels' | 'hydrateTabsSession'
> {
  return {
    reconcileWorktreeTabModels: (worktreeIds) => {
      if (worktreeIds.length === 0) {
        return
      }
      // Switch point: main's frames draw the tab bar, so reconcile writes no structure of its own.
      if (ORCA_LAYOUT_OWNER_IS_MAIN) {
        return
      }
      const patch = projectWorktreeTabModelReconciliations(get(), worktreeIds)
      if (Object.keys(patch).length > 0) {
        set(patch)
      }
    },

    reconcileWorktreeTabModel: (worktreeId) => {
      const reconciliation = projectWorktreeTabModelReconciliation(get(), worktreeId)
      // Switch point: the counts only; main's frames draw the tab bar.
      if (!ORCA_LAYOUT_OWNER_IS_MAIN && Object.keys(reconciliation.patch).length > 0) {
        set(reconciliation.patch)
      }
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
