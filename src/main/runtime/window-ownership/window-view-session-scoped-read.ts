import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { WorkspaceShare } from '../../../shared/window-ownership/window-group-claims'
import { setSafeProp } from '../../../shared/workspace-layout/persistence/stored-record-fields'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../../../shared/workspace/identity/workspace-scope'
import { ownedEditorFileId } from '../../../shared/workspace-session/workspace-session-pane-ownership'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import {
  buildGroupIdByBrowserWorkspaceId,
  buildTerminalGroupIdByEntityId,
  resolveWorkspaceShareForKey,
  type SplitWorkspaceShareContext
} from './browser-workspace-ownership-predicate'

function filterRecordByEntries<T>(
  record: Readonly<Record<string, T>> | undefined,
  keep: (key: string, value: T) => boolean
): Record<string, T> | undefined {
  if (!record) {
    return undefined
  }
  const filtered: Record<string, T> = {}
  for (const [key, value] of Object.entries(record)) {
    if (keep(key, value)) {
      setSafeProp(filtered, key, value)
    }
  }
  return filtered
}

function pickRecordByKeys<T>(
  record: Readonly<Record<string, T>> | undefined,
  keys: readonly string[]
): Record<string, T> | undefined {
  if (!record) {
    return undefined
  }
  const picked: Record<string, T> = {}
  for (const key of keys) {
    if (Object.hasOwn(record, key)) {
      setSafeProp(picked, key, record[key]!)
    }
  }
  return picked
}

function pickSharedRows<T extends { readonly id: string }>(
  record: Readonly<Record<string, T[]>> | undefined,
  keys: readonly string[],
  shareByKey: ReadonlyMap<string, WorkspaceShare | undefined>,
  ownsWorkspace: (ws: string) => boolean,
  groupMapOf: (ws: string) => ReadonlyMap<string, string>
): { readonly rowsByWorktree: Record<string, T[]> | undefined; readonly ownedIds: string[] } {
  if (!record) {
    return { rowsByWorktree: undefined, ownedIds: [] }
  }
  const projected: Record<string, T[]> = {}
  const ownedIds: string[] = []
  for (const key of keys) {
    if (!Object.hasOwn(record, key)) {
      continue
    }
    const rows = record[key] ?? []
    const share = shareByKey.get(key)
    if (share?.kind === 'groups') {
      const groupById = groupMapOf(key)
      const ownsWhole = ownsWorkspace(key)
      const ownedRows = rows.filter((row) => {
        const groupId = groupById.get(row.id)
        return groupId !== undefined ? share.groupIds.has(groupId) : ownsWhole
      })
      if (ownedRows.length > 0 || (rows.length === 0 && ownsWhole)) {
        setSafeProp(projected, key, ownedRows)
      }
      for (const row of ownedRows) {
        ownedIds.push(row.id)
      }
    } else if (share?.kind !== 'none') {
      setSafeProp(projected, key, rows)
      for (const row of rows) {
        ownedIds.push(row.id)
      }
    }
  }
  return { rowsByWorktree: projected, ownedIds }
}

/** O(|onlyWorkspaceKeys|) read projection for move-in rehydration, respecting split group shares. */
export function projectScopedWorkspacesForRead(
  stored: WorkspaceSessionState,
  partition: ExecutionHostId,
  ownsWorkspace: (ws: string) => boolean,
  onlyWorkspaceKeys: ReadonlySet<string>,
  splitShare?: SplitWorkspaceShareContext
): WorkspaceSessionState {
  const scopedKeys: string[] = []
  const scopedShareKeys: string[] = []
  const shareByKey = new Map<string, WorkspaceShare | undefined>()
  const normalizedScope = new Set<string>()
  const addedOwned = new Set<string>()
  const addedShare = new Set<string>()
  for (const rawKey of onlyWorkspaceKeys) {
    const normalized = normalizeWorkspaceSessionKeyToWorkspaceId(rawKey)
    const share = splitShare ? resolveWorkspaceShareForKey(splitShare, normalized) : undefined
    const owned = ownsWorkspace(normalized)
    if (share?.kind === 'none' || (share?.kind !== 'groups' && !owned)) {
      continue
    }
    const candidates = rawKey === normalized ? [normalized] : [normalized, rawKey]
    for (const candidate of candidates) {
      if (!addedShare.has(candidate)) {
        addedShare.add(candidate)
        scopedShareKeys.push(candidate)
        shareByKey.set(candidate, share)
      }
      if (owned && !addedOwned.has(candidate)) {
        addedOwned.add(candidate)
        scopedKeys.push(candidate)
      }
    }
    if (owned) {
      normalizedScope.add(normalized)
    }
  }
  const { rowsByWorktree: projectedTabs, ownedIds: ownedTabIds } = pickSharedRows(
    stored.tabsByWorktree,
    scopedShareKeys,
    shareByKey,
    ownsWorkspace,
    (ws) => buildTerminalGroupIdByEntityId(stored, ws)
  )
  const tabsByWorktree = projectedTabs ?? {}
  const openFilesByWorktree = pickRecordByKeys(stored.openFilesByWorktree, scopedKeys)
  const ownedFileIds: string[] = []
  for (const [worktreeId, files] of Object.entries(openFilesByWorktree ?? {})) {
    for (const file of files) {
      ownedFileIds.push(file.filePath)
      ownedFileIds.push(ownedEditorFileId(file.filePath, worktreeId, file.runtimeEnvironmentId))
    }
  }
  const { rowsByWorktree: browserTabsByWorktree, ownedIds: ownedBrowserTabIds } = pickSharedRows(
    stored.browserTabsByWorktree,
    scopedShareKeys,
    shareByKey,
    ownsWorkspace,
    (ws) => buildGroupIdByBrowserWorkspaceId(stored, ws)
  )
  const lastVisitedKeys = scopedKeys.flatMap((ws) => [ws, `${partition}|${ws}`])
  return {
    ...stored,
    activeRepoId: null,
    activeWorkspaceKey: null,
    activeWorkspaceExecutionHostId: null,
    activeWorktreeId: null,
    activeTabId: null,
    tabsByWorktree,
    terminalLayoutsByTabId: pickRecordByKeys(stored.terminalLayoutsByTabId, ownedTabIds) ?? {},
    ...(stored.localOnlyScrollbackByTabId !== undefined
      ? {
          localOnlyScrollbackByTabId: pickRecordByKeys(
            stored.localOnlyScrollbackByTabId,
            ownedTabIds
          )
        }
      : {}),
    ...(stored.activeWorktreeIdsOnShutdown !== undefined
      ? {
          activeWorktreeIdsOnShutdown: stored.activeWorktreeIdsOnShutdown.filter((ws) =>
            normalizedScope.has(normalizeWorkspaceSessionKeyToWorkspaceId(ws))
          )
        }
      : {}),
    ...(openFilesByWorktree !== undefined ? { openFilesByWorktree } : {}),
    ...(stored.activeFileIdByWorktree !== undefined
      ? { activeFileIdByWorktree: pickRecordByKeys(stored.activeFileIdByWorktree, scopedKeys) }
      : {}),
    ...(browserTabsByWorktree !== undefined ? { browserTabsByWorktree } : {}),
    ...(stored.browserPagesByWorkspace !== undefined
      ? {
          browserPagesByWorkspace: pickRecordByKeys(
            stored.browserPagesByWorkspace,
            ownedBrowserTabIds
          )
        }
      : {}),
    ...(stored.activeBrowserTabIdByWorktree !== undefined
      ? {
          activeBrowserTabIdByWorktree: pickRecordByKeys(
            stored.activeBrowserTabIdByWorktree,
            scopedKeys
          )
        }
      : {}),
    ...(stored.clientHostedBrowserPagesByWorktree !== undefined
      ? {
          clientHostedBrowserPagesByWorktree: pickRecordByKeys(
            stored.clientHostedBrowserPagesByWorktree,
            scopedKeys
          )
        }
      : {}),
    ...(stored.activeTabTypeByWorktree !== undefined
      ? { activeTabTypeByWorktree: pickRecordByKeys(stored.activeTabTypeByWorktree, scopedKeys) }
      : {}),
    ...(stored.activeTabIdByWorktree !== undefined
      ? { activeTabIdByWorktree: pickRecordByKeys(stored.activeTabIdByWorktree, scopedKeys) }
      : {}),
    ...(stored.unifiedTabs !== undefined
      ? { unifiedTabs: pickRecordByKeys(stored.unifiedTabs, scopedKeys) }
      : {}),
    ...(stored.tabGroups !== undefined
      ? { tabGroups: pickRecordByKeys(stored.tabGroups, scopedKeys) }
      : {}),
    ...(stored.tabGroupLayouts !== undefined
      ? { tabGroupLayouts: pickRecordByKeys(stored.tabGroupLayouts, scopedKeys) }
      : {}),
    ...(stored.activeGroupIdByWorktree !== undefined
      ? { activeGroupIdByWorktree: pickRecordByKeys(stored.activeGroupIdByWorktree, scopedKeys) }
      : {}),
    ...(stored.lastVisitedAtByWorktreeId !== undefined
      ? {
          lastVisitedAtByWorktreeId: pickRecordByKeys(
            stored.lastVisitedAtByWorktreeId,
            lastVisitedKeys
          )
        }
      : {}),
    ...(stored.remoteSessionIdsByTabId !== undefined
      ? { remoteSessionIdsByTabId: pickRecordByKeys(stored.remoteSessionIdsByTabId, ownedTabIds) }
      : {}),
    ...(stored.desktopRelayOwnerByTabId !== undefined
      ? {
          desktopRelayOwnerByTabId: pickRecordByKeys(stored.desktopRelayOwnerByTabId, ownedTabIds)
        }
      : {}),
    ...(stored.sleepingAgentSessionsByPaneKey !== undefined
      ? {
          sleepingAgentSessionsByPaneKey: filterRecordByEntries(
            stored.sleepingAgentSessionsByPaneKey,
            (_paneKey, record) =>
              normalizedScope.has(normalizeWorkspaceSessionKeyToWorkspaceId(record.worktreeId))
          )
        }
      : {}),
    ...(stored.markdownFrontmatterVisible !== undefined
      ? {
          markdownFrontmatterVisible: pickRecordByKeys(
            stored.markdownFrontmatterVisible,
            ownedFileIds
          )
        }
      : {}),
    ...(stored.defaultTerminalTabsAppliedByWorktreeId !== undefined
      ? {
          defaultTerminalTabsAppliedByWorktreeId: pickRecordByKeys(
            stored.defaultTerminalTabsAppliedByWorktreeId,
            scopedKeys
          )
        }
      : {})
  }
}
