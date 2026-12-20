import type { StoreApi } from 'zustand'
import type { AppState } from '../../types'
import type { TabsSlice, TabsSliceGet, TabsSliceSet } from './tabs-slice-contract'
import { omitRecordKeys } from '../worktrees/teardown/record-key-omission'
import { replaceRecordEntries } from '../../record-transitions/keyed-record-transitions'

type MaximizeState = Partial<
  Pick<AppState, 'maximizedGroupIdByWorktree' | 'activeGroupIdByWorktree' | 'layoutByWorktree'>
>

/** The focused group a user maximized, while the worktree still has a split layout. */
export function selectMaximizedGroupId(
  state: MaximizeState,
  worktreeId: string
): string | undefined {
  const groupId = state.maximizedGroupIdByWorktree?.[worktreeId]
  return groupId !== undefined &&
    state.activeGroupIdByWorktree?.[worktreeId] === groupId &&
    state.layoutByWorktree?.[worktreeId]?.type === 'split'
    ? groupId
    : undefined
}

export function createTabGroupMaximizeActions(
  set: TabsSliceSet,
  get: TabsSliceGet
): Pick<TabsSlice, 'toggleTabGroupMaximize'> {
  return {
    toggleTabGroupMaximize: (worktreeId, requestedGroupId) => {
      const state = get()
      if (state.layoutByWorktree[worktreeId]?.type !== 'split') {
        return
      }
      const groupId = requestedGroupId ?? state.activeGroupIdByWorktree[worktreeId]
      if (
        groupId === undefined ||
        !(state.groupsByWorktree[worktreeId] ?? []).some((group) => group.id === groupId)
      ) {
        return
      }
      if (state.maximizedGroupIdByWorktree[worktreeId] === groupId) {
        set((current) => ({
          maximizedGroupIdByWorktree: omitRecordKeys(current.maximizedGroupIdByWorktree, [
            worktreeId
          ])
        }))
        return
      }
      // Why: the maximized group must own focus, or tab and group commands would act on a hidden group.
      state.focusGroup(worktreeId, groupId)
      set((current) => ({
        maximizedGroupIdByWorktree: replaceRecordEntries(current.maximizedGroupIdByWorktree, [
          [worktreeId, groupId]
        ])
      }))
    }
  }
}

/** Drops a maximized group when focus moves away, its group closes, or the split collapses. */
export function pruneMaximizedGroupsOnLayoutChange(api: StoreApi<AppState>): void {
  api.subscribe((state, previous) => {
    const maximized = state.maximizedGroupIdByWorktree
    if (
      state.groupsByWorktree === previous.groupsByWorktree &&
      state.activeGroupIdByWorktree === previous.activeGroupIdByWorktree &&
      state.layoutByWorktree === previous.layoutByWorktree &&
      maximized === previous.maximizedGroupIdByWorktree
    ) {
      return
    }
    const stale = Object.entries(maximized)
      .filter(
        ([worktreeId, groupId]) =>
          selectMaximizedGroupId(state, worktreeId) !== groupId ||
          !(state.groupsByWorktree[worktreeId] ?? []).some((group) => group.id === groupId)
      )
      .map(([worktreeId]) => worktreeId)
    if (stale.length > 0) {
      api.setState({ maximizedGroupIdByWorktree: omitRecordKeys(maximized, stale) })
    }
  })
}
