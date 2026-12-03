import type {
  BrowserPage,
  BrowserWorkspace
} from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { Tab, TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { isBrowserPageOfAnotherHost } from '../identity/mirror-row-ownership'
import type { MirroredBrowserTab, WebSessionTabsSyncState } from '../state'

export function findBrowserWorkspaceForRemotePage(
  state: WebSessionTabsSyncState,
  worktreeId: string,
  environmentId: string,
  remotePageId: string,
  preferredWorkspaceId?: string
): { workspace: BrowserWorkspace; page: BrowserPage; unifiedTab: Tab | null } | null {
  const workspaces = state.browserTabsByWorktree[worktreeId] ?? []
  let firstMatch: { workspace: BrowserWorkspace; page: BrowserPage } | null = null
  for (const workspace of workspaces) {
    for (const page of state.browserPagesByWorkspace[workspace.id] ?? []) {
      const handle = state.remoteBrowserPageHandlesByPageId[page.id]
      // A relaunch restores streamed pages without a handle; their saved server page id still names this row.
      const identity = handle ?? {
        environmentId: page.browserRuntimeEnvironmentId,
        remotePageId: page.remoteBrowserPageId
      }
      if (identity.environmentId === environmentId && identity.remotePageId === remotePageId) {
        if (preferredWorkspaceId !== undefined && workspace.id === preferredWorkspaceId) {
          firstMatch = { workspace, page }
          break
        }
        firstMatch ??= { workspace, page }
      }
    }
    if (
      firstMatch &&
      preferredWorkspaceId !== undefined &&
      firstMatch.workspace.id === preferredWorkspaceId
    ) {
      break
    }
  }
  if (!firstMatch) {
    return null
  }
  return {
    ...firstMatch,
    unifiedTab:
      (state.unifiedTabsByWorktree[worktreeId] ?? []).find(
        (tab) => tab.contentType === 'browser' && tab.entityId === firstMatch.workspace.id
      ) ?? null
  }
}

/** Reclaims a stale row from a retired environment that still holds this page id, keeping its local slot. */
export function findReclaimableBrowserWorkspaceForRemotePage(
  state: WebSessionTabsSyncState,
  worktreeId: string,
  environmentId: string,
  remotePageId: string,
  preferredWorkspaceId: string,
  claimedWorkspaceIds: ReadonlySet<string>
): { workspace: BrowserWorkspace; page: BrowserPage; unifiedTab: Tab | null } | null {
  const workspaces = state.browserTabsByWorktree[worktreeId] ?? []
  let firstMatch: { workspace: BrowserWorkspace; page: BrowserPage } | null = null
  for (const workspace of workspaces) {
    if (claimedWorkspaceIds.has(workspace.id)) {
      continue
    }
    const pages = state.browserPagesByWorkspace[workspace.id] ?? []
    for (const page of pages) {
      if (page.id !== remotePageId && page.remoteBrowserPageId !== remotePageId) {
        continue
      }
      if (isBrowserPageOfAnotherHost(state, page, environmentId)) {
        continue
      }
      if (workspace.id === preferredWorkspaceId) {
        return {
          workspace,
          page,
          unifiedTab:
            (state.unifiedTabsByWorktree[worktreeId] ?? []).find(
              (tab) => tab.contentType === 'browser' && tab.entityId === workspace.id
            ) ?? null
        }
      }
      firstMatch ??= { workspace, page }
    }
  }
  if (!firstMatch) {
    return null
  }
  return {
    ...firstMatch,
    unifiedTab:
      (state.unifiedTabsByWorktree[worktreeId] ?? []).find(
        (tab) => tab.contentType === 'browser' && tab.entityId === firstMatch.workspace.id
      ) ?? null
  }
}

/** Returns the surviving mirrored entry when every page of a non-mirrored workspace is already adopted by this snapshot. */
export function findMergedMirroredBrowserEntry(
  state: WebSessionTabsSyncState,
  workspace: BrowserWorkspace,
  environmentId: string,
  mirroredEntryByPageId: ReadonlyMap<string, MirroredBrowserTab>
): MirroredBrowserTab | null {
  const pages = state.browserPagesByWorkspace[workspace.id] ?? []
  if (pages.length > 0) {
    let preferred: MirroredBrowserTab | null = null
    for (const page of pages) {
      const direct = mirroredEntryByPageId.get(page.id)
      const remotePageId =
        page.remoteBrowserPageId ?? state.remoteBrowserPageHandlesByPageId[page.id]?.remotePageId
      const byRemoteId =
        !direct && remotePageId && !isBrowserPageOfAnotherHost(state, page, environmentId)
          ? mirroredEntryByPageId.get(remotePageId)
          : undefined
      const matched = direct ?? byRemoteId
      if (!matched) {
        return null
      }
      if (page.id === workspace.activePageId || !preferred) {
        preferred = matched
      }
    }
    return preferred
  }
  const fallbackIds = [
    ...(workspace.activePageId ? [workspace.activePageId] : []),
    ...(workspace.pageIds ?? [])
  ]
  if (fallbackIds.length === 0) {
    return null
  }
  let preferred: MirroredBrowserTab | null = null
  for (const pageId of fallbackIds) {
    const matched = mirroredEntryByPageId.get(pageId)
    if (!matched) {
      return null
    }
    preferred ??= matched
  }
  return preferred
}

export function buildMergedBrowserUnifiedTabMap(
  currentUnifiedTabs: readonly Tab[],
  mergedBrowserWorkspaceToMirrored: ReadonlyMap<string, MirroredBrowserTab>
): Map<string, string> {
  const result = new Map<string, string>()
  if (mergedBrowserWorkspaceToMirrored.size === 0) {
    return result
  }
  for (const tab of currentUnifiedTabs) {
    if (tab.contentType !== 'browser') {
      continue
    }
    const target = mergedBrowserWorkspaceToMirrored.get(tab.entityId)
    if (target && target.unifiedTab.id !== tab.id) {
      result.set(tab.id, target.unifiedTab.id)
    }
  }
  return result
}

export function resolveMergedActiveBrowserWorkspaceId(
  activeBrowserId: string | null | undefined,
  mergedBrowserWorkspaceToMirrored: ReadonlyMap<string, MirroredBrowserTab>,
  nextBrowserTabs: readonly BrowserWorkspace[] | null
): string | null {
  const resolved = activeBrowserId
    ? (mergedBrowserWorkspaceToMirrored.get(activeBrowserId)?.workspace.id ?? activeBrowserId)
    : null
  return resolved && (nextBrowserTabs ?? []).some((tab) => tab.id === resolved) ? resolved : null
}

export function resolveMergedVisibleUnifiedTabId(
  visibleTabId: string | null,
  previousVisibleTabId: () => string | null,
  mergedBrowserUnifiedTabIds: ReadonlyMap<string, string>,
  validUnifiedTabIds: ReadonlySet<string>
): string | null {
  if (visibleTabId !== null || mergedBrowserUnifiedTabIds.size === 0) {
    return visibleTabId
  }
  const remapped = mergedBrowserUnifiedTabIds.get(previousVisibleTabId() ?? '')
  return remapped && validUnifiedTabIds.has(remapped) ? remapped : null
}

export function buildMergedBrowserGroupRekeys(
  currentGroups: readonly TabGroup[],
  mergedBrowserUnifiedTabIds: ReadonlyMap<string, string>
): Map<string, string> {
  const result = new Map<string, string>()
  if (mergedBrowserUnifiedTabIds.size === 0) {
    return result
  }
  const groupIdByTabId = new Map<string, string>()
  for (const group of currentGroups) {
    for (const tabId of group.tabOrder) {
      if (!groupIdByTabId.has(tabId)) {
        groupIdByTabId.set(tabId, group.id)
      }
    }
  }
  for (const [mergedTabId, targetTabId] of mergedBrowserUnifiedTabIds) {
    const mergedGroupId = groupIdByTabId.get(mergedTabId)
    const targetGroupId = groupIdByTabId.get(targetTabId)
    // Rekey within the same group or before the surviving tab is placed; cross-group duplicates drop cleanly.
    if (!targetGroupId || targetGroupId === mergedGroupId) {
      result.set(mergedTabId, targetTabId)
    }
  }
  return result
}
