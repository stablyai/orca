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
import {
  buildHydratedTabState,
  pruneTabGroupLayoutForGroups,
  type RestoredTerminalTitleChange
} from './tabs-hydration'
import { projectWorktreeTabModelReconciliation } from './tabs-reconciliation'
import { selectFolderWorkspaces } from '../../workspaces/catalog/workspace-record-fields'
import {
  markFullResync,
  replaceRecordEntries
} from '../../record-transitions/keyed-record-transitions'
import { markPatchFullResync } from '../../workspace-layout/seam-record-fields'
import type { AppState } from '../../types'
import {
  heldEmptyGroupsOf,
  placeHeldEmptyGroups
} from '../../../../../shared/workspace-layout/tab-groups/held-empty-groups'
import { heldOrder } from '../../workspace-layout/frames/workspace-layout-frame-held-tabs'
import { liveHostedBrowserTabIds } from '../browser/hydration/browser-hydration-scoped-merge'
import { legacyEditorTabs } from './legacy-editor-tab-hydration'
import { layoutSpanningGroups } from './tab-group-reference-repair'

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

// Restore only the live browser rows and their placement. Replaying a whole frame drops session-only drafts.
function withLiveBrowserRows(
  state: AppState,
  session: WorkspaceSessionState,
  keys: readonly string[]
): WorkspaceSessionState {
  const hosted = liveHostedBrowserTabIds(state, keys)
  if (!hosted.size) {
    return session
  }
  const unifiedTabs = { ...(session.unifiedTabs ?? legacyEditorTabs(session)) }
  const tabGroups = { ...session.tabGroups }
  const tabGroupLayouts = { ...session.tabGroupLayouts }
  const selectedGroups = new Map<string, string>()
  for (const key of keys) {
    const rows = (state.unifiedTabsByWorktree[key] ?? []).filter(
      (tab) => tab.contentType === 'browser' && hosted.has(tab.entityId)
    )
    if (!rows.length) {
      continue
    }
    const rowIds = new Set(rows.map((tab) => tab.id))
    unifiedTabs[key] = [
      ...(unifiedTabs[key] ?? []).filter(
        (tab) => tab.contentType !== 'browser' || !hosted.has(tab.entityId ?? tab.id)
      ),
      ...rows
    ]
    const savedGroups = tabGroups[key] ?? []
    const groups = new Map(savedGroups.map((group) => [group.id, group]))
    for (const drawn of state.groupsByWorktree[key] ?? []) {
      if (!drawn.tabOrder.some((id) => rowIds.has(id))) {
        continue
      }
      const selected = drawn.activeTabId && rowIds.has(drawn.activeTabId)
      if (selected && state.activeGroupIdByWorktree[key] === drawn.id) {
        selectedGroups.set(key, drawn.id)
      }
      const saved = groups.get(drawn.id) ?? drawn
      groups.set(drawn.id, {
        ...(selected ? drawn : saved),
        tabOrder: heldOrder(saved, drawn, rowIds)
      })
    }
    if (groups.size > savedGroups.length && state.layoutByWorktree[key]) {
      // Place missing split groups as empty slots before hydration fills them with their rows.
      const slots = [...groups.keys()].slice(savedGroups.length).map((id) => ({ id, tabOrder: [] }))
      const held = heldEmptyGroupsOf({
        worktreeId: key,
        tabs: [],
        groups: slots,
        groupLayout:
          pruneTabGroupLayoutForGroups(state.layoutByWorktree[key], new Set(groups.keys())) ??
          undefined
      })
      const placed = placeHeldEmptyGroups(
        {
          worktreeId: key,
          tabs: [],
          groups: savedGroups,
          groupLayout: savedGroups.length
            ? layoutSpanningGroups(savedGroups, tabGroupLayouts[key])
            : undefined
        },
        held
      )
      if (placed.workspace.groupLayout) {
        tabGroupLayouts[key] = placed.workspace.groupLayout
      }
    }
    tabGroups[key] = [...groups.values()]
  }
  const activeGroupIdByWorktree = replaceRecordEntries(
    session.activeGroupIdByWorktree ?? {},
    selectedGroups
  )
  return { ...session, unifiedTabs, tabGroups, tabGroupLayouts, activeGroupIdByWorktree }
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
        options?.replaceWorkspaceKeys
          ? withLiveBrowserRows(state, session, options.replaceWorkspaceKeys)
          : session,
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
