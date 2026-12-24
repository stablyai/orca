import type { StoreApi } from 'zustand'
import type { AppState } from '@/store/types'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'

/** The split group showing a bot's Home; `fallbackTabId` is what it showed once that tab was gone. */
export type ShownHomeGroups = Map<string, { groupId: string; fallbackTabId?: string | null }>

/** A replacement Home can leave its group on another chat for a while. Shows Home there again
 *  unless someone picked a tab in between, and never moves focus. */
export function keepHomeShown(
  store: StoreApi<AppState>,
  shown: ShownHomeGroups,
  worktreeId: string,
  home: Tab | undefined
): void {
  const state = store.getState()
  const groups = state.groupsByWorktree[worktreeId] ?? []
  const held = shown.get(worktreeId)
  const heldGroup = held && groups.find((group) => group.id === held.groupId)
  if (held && !(home && heldGroup?.tabOrder.includes(home.id))) {
    held.fallbackTabId ??= heldGroup?.activeTabId
    return
  }
  if (!home) {
    return
  }
  const group = groups.find((candidate) => candidate.tabOrder.includes(home.id))
  const returned =
    held?.fallbackTabId !== undefined &&
    group?.id === held.groupId &&
    group.activeTabId === held.fallbackTabId
  if (returned) {
    // Why: this pass runs inside a store publish, which would overwrite a selection made now.
    queueMicrotask(() => {
      const focused = store.getState().activeGroupIdByWorktree[worktreeId]
      store.getState().activateTab(home.id, { worktreeId, recordFocus: false })
      // Activating also focuses the tab's group; the user's focused group stays.
      if (focused) {
        store.getState().focusGroup(worktreeId, focused)
      }
    })
  }
  if (group && (returned || group.activeTabId === home.id)) {
    shown.set(worktreeId, { groupId: group.id })
  } else {
    shown.delete(worktreeId)
  }
}
