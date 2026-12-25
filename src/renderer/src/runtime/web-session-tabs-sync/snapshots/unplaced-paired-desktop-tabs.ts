import type { TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { reconcileClientOwnedTabPlacement } from '../placement/web-session-client-owned-tab-placement'
import type { prepareWebSessionTabsSnapshotUnified } from './apply-preparation-unified'

/** A paired desktop's rows no group holds yet, and whether they still wait for the server's groups:
 *  a group drawn before the server answers would pass for the user's own arrangement (#77165). */
export function unplacedPairedDesktopTabs({
  state,
  worktreeId,
  options,
  nextBrowserTabs,
  nextUnifiedTabs,
  retainedUnifiedTabs
}: ReturnType<typeof prepareWebSessionTabsSnapshotUnified>): {
  awaitsServerLayout: boolean
  tabIds: string[]
} {
  const groups = state.groupsByWorktree[worktreeId] ?? []
  const pairedDesktopTabIds = new Set(
    nextBrowserTabs?.flatMap((tab) => (tab.isPairedDesktopPage ? [tab.id] : []))
  )
  const tabIds =
    pairedDesktopTabIds.size === 0
      ? []
      : retainedUnifiedTabs
          .filter(
            (tab) =>
              tab.contentType === 'browser' &&
              pairedDesktopTabIds.has(tab.entityId) &&
              !groups.some((group) => group.tabOrder.includes(tab.id))
          )
          .map((tab) => tab.id)
  const awaitsServerLayout =
    options?.awaitsServerLayout === true &&
    groups.every((group) => group.tabOrder.length === 0) &&
    (options.contentScope === 'browser' ||
      (tabIds.length > 0 && tabIds.length === nextUnifiedTabs?.length))
  return { awaitsServerLayout, tabIds }
}

/** A first adoption's groups with the rows that waited for them, its own active tabs kept. */
export function withTabsInFirstGroup(
  groups: TabGroup[] | null,
  tabIds: readonly string[],
  { worktreeId, validUnifiedTabIds }: ReturnType<typeof prepareWebSessionTabsSnapshotUnified>
): TabGroup[] | null {
  const groupId = groups?.[0]?.id
  if (!groups || !groupId || tabIds.length === 0) {
    return groups
  }
  return reconcileClientOwnedTabPlacement({
    currentGroups: groups,
    worktreeId,
    validUnifiedTabIds,
    adoptedTabs: tabIds.map((tabId) => ({ tabId, groupId })),
    placementMoves: [],
    rekeyedTabIds: new Map(),
    intentTabId: null,
    reservedEmptyGroupFallbackTabId: null,
    currentActiveGroupId: null,
    currentLayout: null,
    isGroupReserved: () => true
  }).groups
}
