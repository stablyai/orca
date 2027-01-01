// What each device shows of a workspace's tabs, and moving a replaced chat's successor into its place.
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { StoredClientSessionTabSelection } from './client-session-tab-closed-selection'
import { topLevelTabId } from './client-session-tab-selection-projection'

type StatesByClient = Map<string, Map<string, StoredClientSessionTabSelection>>

export function shownClientTopLevelTabId(
  statesByClient: StatesByClient,
  snapshot: RuntimeMobileSessionTabsResult,
  clientNavigationId: string
): string | null {
  const state = statesByClient.get(clientNavigationId)?.get(snapshot.worktree)
  // A device that never picked a tab follows the host's selection.
  const activeTabId = state?.shouldPersist ? state.selection.activeTabId : snapshot.activeTabId
  const tab = snapshot.tabs.find((candidate) => candidate.id === activeTabId)
  return tab ? topLevelTabId(tab) : null
}

/** Read before the old tab closes. The returned call shows `nextTabId` on the devices (offline ones
 *  too) that showed `tabId` and have not picked since; true when one did. */
export function holdShownClientSessionTab(
  statesByClient: StatesByClient,
  worktreeId: string,
  tabId: string,
  persist: () => void,
  preserveSelectedAtClientId?: string
): (nextTabId: string) => boolean {
  const held = [...statesByClient].flatMap(([clientNavigationId, statesByWorktree]) => {
    const state = statesByWorktree.get(worktreeId)
    if (!state) {
      return []
    }
    const active = state.selection.activeTabId === tabId
    const groupIds = Object.entries(state.selection.activeTabIdByGroupId).flatMap(
      ([groupId, shown]) => (shown === tabId ? [groupId] : [])
    )
    return active || groupIds.length > 0
      ? [{ clientNavigationId, revision: state.revision, active, groupIds }]
      : []
  })
  return (nextTabId) => {
    let moved = false
    for (const { clientNavigationId, revision, active, groupIds } of held) {
      const statesByWorktree = statesByClient.get(clientNavigationId)
      const state = statesByWorktree?.get(worktreeId)
      if (!statesByWorktree || !state || state.revision !== revision) {
        continue
      }
      const { selectedAt, ...withoutSelectedAt } = state.selection
      const nextActiveTabId = active ? nextTabId : withoutSelectedAt.activeTabId
      const keepSelectedAt =
        selectedAt !== undefined &&
        (!active ||
          nextActiveTabId === withoutSelectedAt.activeTabId ||
          clientNavigationId === preserveSelectedAtClientId)
      statesByWorktree.set(worktreeId, {
        ...state,
        revision: revision + 1,
        selection: {
          ...withoutSelectedAt,
          activeTabId: nextActiveTabId,
          activeTabIdByGroupId: {
            ...withoutSelectedAt.activeTabIdByGroupId,
            ...Object.fromEntries(groupIds.map((groupId) => [groupId, nextTabId]))
          },
          ...(withoutSelectedAt.recentTabIds
            ? {
                recentTabIds: withoutSelectedAt.recentTabIds.map((id) =>
                  id === tabId ? nextTabId : id
                )
              }
            : {}),
          ...(keepSelectedAt ? { selectedAt } : {})
        }
      })
      moved = true
    }
    if (moved) {
      persist()
    }
    return moved
  }
}
