import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../../../shared/workspace/identity/workspace-scope'
import { ownedEditorFileId } from '../../../shared/workspace-session/workspace-session-pane-ownership'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'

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
      Object.defineProperty(filtered, key, {
        value,
        enumerable: true,
        configurable: true,
        writable: true
      })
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
      Object.defineProperty(picked, key, {
        value: record[key]!,
        enumerable: true,
        configurable: true,
        writable: true
      })
    }
  }
  return picked
}

/** O(|onlyWorkspaceKeys|) read projection for move-in rehydration so large partitions never scan all workspaces. */
export function projectScopedWorkspacesForRead(
  stored: WorkspaceSessionState,
  partition: ExecutionHostId,
  ownsWorkspace: (ws: string) => boolean,
  onlyWorkspaceKeys: ReadonlySet<string>
): WorkspaceSessionState {
  const scopedKeys: string[] = []
  const normalizedScope = new Set<string>()
  const addedKeys = new Set<string>()
  for (const rawKey of onlyWorkspaceKeys) {
    const normalized = normalizeWorkspaceSessionKeyToWorkspaceId(rawKey)
    if (!ownsWorkspace(normalized)) {
      continue
    }
    normalizedScope.add(normalized)
    for (const candidate of rawKey === normalized ? [normalized] : [normalized, rawKey]) {
      if (!addedKeys.has(candidate)) {
        addedKeys.add(candidate)
        scopedKeys.push(candidate)
      }
    }
  }
  const tabsByWorktree = pickRecordByKeys(stored.tabsByWorktree, scopedKeys) ?? {}
  const ownedTabIds: string[] = []
  for (const tabs of Object.values(tabsByWorktree)) {
    for (const tab of tabs ?? []) {
      ownedTabIds.push(tab.id)
    }
  }
  const openFilesByWorktree = pickRecordByKeys(stored.openFilesByWorktree, scopedKeys)
  const ownedFileIds: string[] = []
  for (const [worktreeId, files] of Object.entries(openFilesByWorktree ?? {})) {
    for (const file of files) {
      ownedFileIds.push(file.filePath)
      ownedFileIds.push(ownedEditorFileId(file.filePath, worktreeId, file.runtimeEnvironmentId))
    }
  }
  const browserTabsByWorktree = pickRecordByKeys(stored.browserTabsByWorktree, scopedKeys)
  const ownedBrowserTabIds: string[] = []
  for (const tabs of Object.values(browserTabsByWorktree ?? {})) {
    for (const tab of tabs ?? []) {
      ownedBrowserTabIds.push(tab.id)
    }
  }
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
