import { structuredLaunchSlotIds } from '@/lib/agent-session/launch/structured-agent-session-launch-persistence'
import type { TabGroup } from '#shared/workspace-layout/tab-groups/tab-types'
import { sameStringArray } from '@/runtime/web-session-tabs-sync/snapshots/state-equality-core'
import { sanitizeRecentTabIds } from './tab-selection-history'

/** Drops tabs that no longer exist from every group, and groups this emptied; unchanged groups keep their reference. */
export function dropStaleTabsFromGroups(
  groups: TabGroup[],
  worktreeId: string,
  validTabIds: ReadonlySet<string>
): TabGroup[] {
  const cleaned = groups.map((group) => dropStaleTabsFromGroup(group, worktreeId, validTabIds))
  return validTabIds.size > 0
    ? cleaned.filter(
        // Preserve intentional empty panes; only collapse groups emptied by stale-tab cleanup.
        (group, index) => group.tabOrder.length > 0 || groups[index].tabOrder.length === 0
      )
    : cleaned
}

function dropStaleTabsFromGroup(
  group: TabGroup,
  worktreeId: string,
  validTabIds: ReadonlySet<string>
): TabGroup {
  let launchSlots: Set<string> | undefined
  const tabOrder = group.tabOrder.filter(
    (tabId) =>
      validTabIds.has(tabId) ||
      (launchSlots ??= structuredLaunchSlotIds(worktreeId, group.id)).has(tabId)
  )
  const realOrder = tabOrder.filter((id) => validTabIds.has(id))
  const activeTabId =
    group.activeTabId && validTabIds.has(group.activeTabId)
      ? group.activeTabId
      : (realOrder[0] ?? null)
  const recentTabIds = sanitizeRecentTabIds(group.recentTabIds, realOrder)
  return activeTabId === group.activeTabId &&
    sameStringArray(tabOrder, group.tabOrder) &&
    sameStringArray(recentTabIds, group.recentTabIds ?? [])
    ? group
    : { ...group, tabOrder, activeTabId, recentTabIds }
}
