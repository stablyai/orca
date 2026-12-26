import type { StoreApi } from 'zustand'
import type { AppState } from '@/store/types'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'

/** The split group showing a bot's Home. `fallbackTabId` is what it showed once that tab left it;
 *  `closed` says the tab left the window rather than the group. */
export type ShownHomeGroups = Map<
  string,
  { groupId: string; homeId: string; fallbackTabId?: string | null; closed?: boolean }
>

/** A replacement Home shows where the old one did, unless that group's selection changed at all in
 *  between. The same Home coming back after a close changes nothing. Never moves focus. */
export function keepHomeShown(
  store: StoreApi<AppState>,
  shown: ShownHomeGroups,
  worktreeId: string,
  home: Tab | undefined
): void {
  const groups = store.getState().groupsByWorktree[worktreeId] ?? []
  const held = shown.get(worktreeId)
  if (held) {
    const group = groups.find((candidate) => candidate.id === held.groupId)
    const inGroup = home !== undefined && group?.tabOrder.includes(home.id) === true
    const selected = home !== undefined && group?.activeTabId === home.id
    const left = held.fallbackTabId !== undefined
    if (
      !group ||
      (!selected && (left ? group.activeTabId !== held.fallbackTabId : inGroup)) ||
      // Someone selected Home in another group.
      groups.some((other) => other !== group && other.activeTabId === home?.id)
    ) {
      shown.delete(worktreeId)
      return
    }
    if (!inGroup) {
      // Also a new Home listed in another group before placement moves it.
      held.fallbackTabId = group.activeTabId
      held.closed ||= home === undefined
      return
    }
    if (!selected) {
      if (held.closed && home.id === held.homeId) {
        shown.delete(worktreeId)
        return
      }
      held.homeId = home.id
      held.closed = false
      showLater(store, shown, worktreeId, home.id)
      return
    }
  }
  const showing = home && groups.find((group) => group.activeTabId === home.id)
  if (showing) {
    shown.set(worktreeId, { groupId: showing.id, homeId: home.id })
  }
}

/** This pass runs inside a store publish, which would overwrite a selection made now. */
function showLater(
  store: StoreApi<AppState>,
  shown: ShownHomeGroups,
  worktreeId: string,
  homeId: string
): void {
  const held = shown.get(worktreeId)
  queueMicrotask(() => {
    const state = store.getState()
    const group = state.groupsByWorktree[worktreeId]?.find((item) => item.id === held?.groupId)
    if (
      shown.get(worktreeId) !== held ||
      group?.activeTabId !== held?.fallbackTabId ||
      !group?.tabOrder.includes(homeId)
    ) {
      return
    }
    const focused = state.activeGroupIdByWorktree[worktreeId]
    state.activateTab(homeId, { worktreeId, recordFocus: false })
    // Activating also focuses the tab's group; the user's focused group stays.
    if (focused) {
      store.getState().focusGroup(worktreeId, focused)
    }
  })
}
