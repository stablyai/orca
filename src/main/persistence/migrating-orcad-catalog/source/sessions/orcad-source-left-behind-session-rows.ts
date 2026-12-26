import type { BrowserWorkspace } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { ORCA_BROWSER_PARTITION } from '../../../../../shared/browser/browser-session-partition'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { ownedEditorFileId } from '../../../../../shared/workspace-session/workspace-session-pane-ownership'
import { holdsUnsavedText } from '../../../../../shared/workspace-session/repeated-editor-files'
import { isHostBoundOpenFile } from '../worktrees/orcad-source-draft-rename'
import { isOrcadSourceTabHost } from './orcad-source-workspace-session-eligibility'
import {
  orcadMigrationOwnerMatchesScope,
  type OrcadMigrationSourceScope
} from '../catalog/orcad-source-scope'

/** Filter an export copy; retain unsupported rows in the source profile for downgrade. */
export function withoutLeftBehindSessionRows(
  session: WorkspaceSessionState,
  scope: OrcadMigrationSourceScope,
  /** "Move anyway" also excludes clean host-bound files and foreign-host tabs. */
  leaveBehind = false,
  /** Allow drafts only where a retained host-partition copy survives the move. */
  options: { leaveDrafts: boolean } = { leaveDrafts: false }
): WorkspaceSessionState {
  const owns = (ownerKey: string): boolean => orcadMigrationOwnerMatchesScope(ownerKey, scope)
  const isolated = new Set(
    Object.entries(session.browserTabsByWorktree ?? {}).flatMap(([ownerKey, workspaces]) =>
      owns(ownerKey) ? workspaces.filter(usesSessionProfile).map((workspace) => workspace.id) : []
    )
  )
  const hiddenFiles = hiddenHostBoundFiles(session, owns, leaveBehind, options.leaveDrafts)
  const foreignTabs = leaveBehind
    ? Object.entries(session.unifiedTabs ?? {}).flatMap(([ownerKey, tabs]) =>
        owns(ownerKey)
          ? tabs.filter(
              (tab) =>
                tab.executionHostId !== undefined &&
                !isOrcadSourceTabHost(tab.executionHostId, scope)
            )
          : []
      )
    : []
  const foreignTabIds = new Set(foreignTabs.map((tab) => tab.id))
  // Legacy terminal rows/layouts use entity IDs, so exclude both identities.
  const foreignTerminalIds = new Set(
    foreignTabs.filter((tab) => tab.contentType === 'terminal').flatMap((t) => [t.id, t.entityId])
  )
  if (isolated.size === 0 && hiddenFiles.size === 0 && foreignTabIds.size === 0) {
    return session
  }
  const keepsFile = (ownerKey: string, filePath: string): boolean =>
    !hiddenFiles.get(ownerKey)?.has(filePath)
  const droppedTabIds = new Set([
    ...foreignTabIds,
    ...Object.values(session.unifiedTabs ?? {})
      .flat()
      .filter((tab) => tab.contentType === 'browser' && isolated.has(tab.entityId))
      .map((tab) => tab.id),
    ...hiddenFileTabIds(session, hiddenFiles)
  ])
  return structuredClone({
    ...session,
    browserTabsByWorktree: mapRows(session.browserTabsByWorktree, (_key, workspaces) =>
      workspaces.filter((workspace) => !isolated.has(workspace.id))
    ),
    browserPagesByWorkspace: Object.fromEntries(
      Object.entries(session.browserPagesByWorkspace ?? {}).filter(([id]) => !isolated.has(id))
    ),
    activeBrowserTabIdByWorktree: Object.fromEntries(
      Object.entries(session.activeBrowserTabIdByWorktree ?? {}).filter(
        ([, id]) => !isolated.has(id ?? '')
      )
    ),
    unifiedTabs: mapRows(session.unifiedTabs, (_key, tabs) =>
      tabs.filter((tab) => !droppedTabIds.has(tab.id))
    ),
    tabGroups: mapRows(session.tabGroups, (_key, groups) =>
      groups.map((group) => withoutTabs(group, droppedTabIds))
    ),
    openFilesByWorktree: mapRows(session.openFilesByWorktree, (ownerKey, files) =>
      files.filter((file) => keepsFile(ownerKey, file.filePath))
    ),
    activeFileIdByWorktree: Object.fromEntries(
      Object.entries(session.activeFileIdByWorktree ?? {}).filter(
        ([ownerKey, fileId]) => !fileId || keepsFile(ownerKey, fileId)
      )
    ),
    ...withoutForeignTerminalRows(session, foreignTerminalIds)
  })
}

/** Also remove legacy rows or hydration would resurrect the skipped tabs. */
function withoutForeignTerminalRows(
  session: WorkspaceSessionState,
  tabIds: ReadonlySet<string>
): Partial<WorkspaceSessionState> {
  if (tabIds.size === 0) {
    return {}
  }
  const keepTab = ([tabId]: [string, unknown]): boolean => !tabIds.has(tabId)
  // Match worktreeIdForPaneKey for legacy tab:0 keys and UUID leaves.
  const keepPane = ([paneKey]: [string, unknown]): boolean =>
    !tabIds.has(paneKey.slice(0, Math.max(0, paneKey.lastIndexOf(':'))))
  const filtered = <T>(
    rows: Record<string, T> | undefined,
    keep: (entry: [string, T]) => boolean
  ): Record<string, T> | undefined =>
    rows ? Object.fromEntries(Object.entries(rows).filter(keep)) : rows
  return {
    tabsByWorktree: Object.fromEntries(
      Object.entries(session.tabsByWorktree).map(([ownerKey, tabs]) => [
        ownerKey,
        tabs.filter((tab) => !tabIds.has(tab.id))
      ])
    ),
    terminalLayoutsByTabId: Object.fromEntries(
      Object.entries(session.terminalLayoutsByTabId).filter(keepTab)
    ),
    activeTabIdByWorktree: filtered(
      session.activeTabIdByWorktree,
      ([, tabId]) => !tabIds.has(tabId ?? '')
    ),
    remoteSessionIdsByTabId: filtered(session.remoteSessionIdsByTabId, keepTab),
    localOnlyScrollbackByTabId: filtered(session.localOnlyScrollbackByTabId, keepTab),
    sleepingAgentSessionsByPaneKey: filtered(session.sleepingAgentSessionsByPaneKey, keepPane),
    terminalPtyIncarnationsByPaneKey: filtered(session.terminalPtyIncarnationsByPaneKey, keepPane),
    terminalSurfaceTombstonesByPaneKey: filtered(
      session.terminalSurfaceTombstonesByPaneKey,
      ([paneKey, tombstone]) => keepPane([paneKey, tombstone]) && !tabIds.has(tombstone.parentTabId)
    ),
    closedTerminalTabTombstonesByTabId: filtered(
      session.closedTerminalTabTombstonesByTabId,
      ([tabId]) => !tabIds.has(tabId)
    )
  }
}

/** Drop file tabs too or the server would reopen blank panes. */
function hiddenFileTabIds(
  session: WorkspaceSessionState,
  hiddenFiles: ReadonlyMap<string, ReadonlySet<string>>
): string[] {
  return Object.entries(session.unifiedTabs ?? {}).flatMap(([ownerKey, tabs]) => {
    const hidden = hiddenFiles.get(ownerKey)
    if (!hidden) {
      return []
    }
    const fileIds = new Set(
      (session.openFilesByWorktree?.[ownerKey] ?? []).flatMap((file) =>
        hidden.has(file.filePath)
          ? [file.filePath, ownedEditorFileId(file.filePath, ownerKey, file.runtimeEnvironmentId)]
          : []
      )
    )
    return tabs
      .filter(
        (tab) =>
          tab.contentType !== 'terminal' &&
          tab.contentType !== 'browser' &&
          (fileIds.has(tab.id) || fileIds.has(tab.entityId))
      )
      .map((tab) => tab.id)
  })
}

function mapRows<T>(
  rows: Record<string, T[]> | undefined,
  map: (ownerKey: string, row: T[]) => T[]
): Record<string, T[]> | undefined {
  return rows
    ? Object.fromEntries(Object.entries(rows).map(([key, row]) => [key, map(key, row)]))
    : rows
}

function withoutTabs(group: TabGroup, tabIds: ReadonlySet<string>): TabGroup {
  const tabOrder = group.tabOrder.filter((id) => !tabIds.has(id))
  const recentTabIds = group.recentTabIds?.filter((id) => !tabIds.has(id))
  const activeTabId =
    group.activeTabId && tabIds.has(group.activeTabId)
      ? (recentTabIds?.at(-1) ?? tabOrder[0] ?? null)
      : group.activeTabId
  return { ...group, tabOrder, ...(recentTabIds ? { recentTabIds } : {}), activeTabId }
}

export function isOrcaProfileBrowserDefaultPartition(partition: string): boolean {
  return (
    partition === ORCA_BROWSER_PARTITION ||
    (partition.startsWith('persist:orca-profile-') &&
      partition.endsWith('-browser-default') &&
      !partition.includes('-browser-session-'))
  )
}

// Desktop-only login profiles cannot migrate; tabs using Default can.
function usesSessionProfile(workspace: BrowserWorkspace): boolean {
  const { sessionProfileId, sessionPartition } = workspace
  return (
    (sessionProfileId ? sessionProfileId !== 'default' : false) ||
    (sessionPartition ? !isOrcaProfileBrowserDefaultPartition(sessionPartition) : false)
  )
}

/** Drop unseen foreign-host files only when they have no unsaved draft. */
function hiddenHostBoundFiles(
  session: WorkspaceSessionState,
  owns: (ownerKey: string) => boolean,
  leaveBehind: boolean,
  leaveDrafts: boolean
): Map<string, Set<string>> {
  const hidden = new Map<string, Set<string>>()
  // Without the unified model, hydration shows every saved file as a tab.
  if (!leaveBehind && (!session.unifiedTabs || !session.tabGroups)) {
    return hidden
  }
  for (const [ownerKey, files] of Object.entries(session.openFilesByWorktree ?? {})) {
    if (!owns(ownerKey)) {
      continue
    }
    const shown = new Set(
      (session.unifiedTabs?.[ownerKey] ?? []).flatMap((tab) => [tab.id, tab.entityId])
    )
    for (const file of files) {
      const visible =
        shown.has(file.filePath) ||
        shown.has(ownedEditorFileId(file.filePath, ownerKey, file.runtimeEnvironmentId))
      const clean = !holdsUnsavedText(file)
      if (
        isHostBoundOpenFile(file) &&
        (clean || (leaveBehind && leaveDrafts)) &&
        (leaveBehind || !visible)
      ) {
        hidden.set(ownerKey, (hidden.get(ownerKey) ?? new Set()).add(file.filePath))
      }
    }
  }
  return hidden
}
