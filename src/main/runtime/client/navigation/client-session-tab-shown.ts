// What each device shows of a workspace's tabs, and moving a replaced chat's successor into its place.
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { worktreeIdsEqual } from '#shared/worktree/id'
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
  persist: () => void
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
      const { selection } = state
      const nextActiveTabId = active ? nextTabId : selection.activeTabId
      // Keep selectedAt as the comparison baseline, but mark auto-replaced picks ineligible.
      const selectedAtReplaced =
        selection.selectedAt !== undefined &&
        (selection.selectedAtReplaced === true ||
          (active && nextActiveTabId !== selection.activeTabId))
      statesByWorktree.set(worktreeId, {
        ...state,
        revision: revision + 1,
        selection: {
          ...selection,
          activeTabId: nextActiveTabId,
          activeTabIdByGroupId: {
            ...selection.activeTabIdByGroupId,
            ...Object.fromEntries(groupIds.map((groupId) => [groupId, nextTabId]))
          },
          ...(selection.recentTabIds
            ? {
                recentTabIds: selection.recentTabIds.map((id) => (id === tabId ? nextTabId : id))
              }
            : {}),
          ...(selectedAtReplaced ? { selectedAtReplaced: true } : {})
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

export type ExplicitPickMark = { selectedAt: number; seq?: number; hydrated?: true }

export function findWorktreeEntry<T>(
  byClient: ReadonlyMap<string, ReadonlyMap<string, T>>,
  clientId: string,
  worktreeId: string
): T | undefined {
  const byWorktree = byClient.get(clientId)
  const direct = byWorktree?.get(worktreeId)
  if (direct !== undefined || !byWorktree) {
    return direct
  }
  for (const [key, value] of byWorktree) {
    if (worktreeIdsEqual(key, worktreeId)) {
      return value
    }
  }
  return undefined
}

export function isNewerOrEqualPick(
  incoming: ExplicitPickMark,
  previous: ExplicitPickMark | undefined
): boolean {
  if (!previous || (previous.hydrated && incoming.seq !== undefined)) {
    return true
  }
  return incoming.seq !== undefined && previous.seq !== undefined
    ? incoming.seq >= previous.seq
    : incoming.selectedAt >= previous.selectedAt
}

/** Stamps a caller's comparison baseline for non-chat desktop picks without moving tabs. */
export function writeCallerPickBaseline(
  statesByWorktree: Map<string, StoredClientSessionTabSelection>,
  worktreeId: string,
  selectedAt: number,
  snapshot?: Pick<RuntimeMobileSessionTabsResult, 'activeTabId' | 'activeGroupId'>
): void {
  let key = worktreeId
  let existing = statesByWorktree.get(worktreeId)
  if (!existing) {
    for (const [candidateKey, candidate] of statesByWorktree) {
      if (worktreeIdsEqual(candidateKey, worktreeId)) {
        key = candidateKey
        existing = candidate
        break
      }
    }
  }
  statesByWorktree.set(
    key,
    existing
      ? {
          ...existing,
          shouldPersist: true,
          selection: { ...existing.selection, selectedAt, selectedAtReplaced: true }
        }
      : {
          selection: {
            activeTabId: snapshot?.activeTabId ?? null,
            activeGroupId: snapshot?.activeGroupId ?? null,
            activeTabIdByGroupId: {},
            selectedAt,
            selectedAtReplaced: true
          },
          revision: 0,
          shouldPersist: true,
          closedTabIds: new Set()
        }
  )
}
