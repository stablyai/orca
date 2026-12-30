import type { BrowserWorkspace } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { Tab, TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { isBrowserPageOfAnotherHost } from '../identity/mirror-row-ownership'
import type { MirroredBrowserTab, WebSessionTabsSyncState } from '../state'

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

export function prepareMergedBrowserGroupUpdates(
  currentGroups: readonly TabGroup[],
  activeGroupId: string | null | undefined,
  mergedBrowserUnifiedTabIds: ReadonlyMap<string, string>
): { rekeys: Map<string, string>; crossGroupFocusTabId: string | null } {
  const rekeys = new Map<string, string>()
  if (mergedBrowserUnifiedTabIds.size === 0) {
    return { rekeys, crossGroupFocusTabId: null }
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
      rekeys.set(mergedTabId, targetTabId)
    }
  }
  const activeGroup =
    (activeGroupId ? currentGroups.find((group) => group.id === activeGroupId) : null) ??
    currentGroups[0]
  const activeTabId = activeGroup?.activeTabId
  const crossGroupFocusTabId =
    activeTabId && !rekeys.has(activeTabId)
      ? (mergedBrowserUnifiedTabIds.get(activeTabId) ?? null)
      : null
  return { rekeys, crossGroupFocusTabId }
}
