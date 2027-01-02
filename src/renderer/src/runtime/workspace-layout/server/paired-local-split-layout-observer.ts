// Live setting-toggle and user-edit observer for per-device paired workspace split layouts.

import { isSeparatePairedSplitLayoutWorkspace } from '#shared/workspace-layout/tab-groups/paired-local-split-layout'
import { ownWorkspaceKeys } from '@/lib/workspace/ownership/own-workspace-entries'
import {
  capturePairedLocalSplitLayoutFromState,
  type LocalSplitStoreSlice
} from './paired-local-split-layout-controller'

/** Snapshot all currently displayed workspaces for `environmentId` on `false -> true` toggle. */
export function seedPairedLocalSplitLayoutsOnEnable(
  environmentId: string,
  worktreeIds: Iterable<string>,
  state: Pick<
    LocalSplitStoreSlice,
    'groupsByWorktree' | 'layoutByWorktree' | 'activeGroupIdByWorktree'
  >
): void {
  for (const worktreeId of worktreeIds) {
    capturePairedLocalSplitLayoutFromState(environmentId, worktreeId, state)
  }
}

/** Observe live setting toggles and local split edits for one paired server's layout stream. */
export function createPairedSeparateLayoutObserver(options: {
  environmentId: string
  initialSeparate: boolean
  isLive: () => boolean
  getGated: () => ReadonlySet<string>
  isOwnedWorkspace?: (worktreeId: string) => boolean
  isApplyingFrame: () => boolean
  onEnabled: () => void
  onDisabled: () => void
}): {
  isSeparate: () => boolean
  onStoreChange: (state: LocalSplitStoreSlice, previous: LocalSplitStoreSlice) => void
} {
  let separate = options.initialSeparate
  return {
    isSeparate: () => separate,
    onStoreChange: (state, previous) => {
      const nextSeparate = isSeparatePairedSplitLayoutWorkspace(
        state.settings,
        options.environmentId
      )
      if (nextSeparate !== separate) {
        separate = nextSeparate
        if (nextSeparate) {
          const seedWorktreeIds = new Set(options.getGated())
          if (options.isOwnedWorkspace) {
            for (const worktreeId of ownWorkspaceKeys(state.groupsByWorktree)) {
              if (
                options.isOwnedWorkspace(worktreeId) &&
                isSeparatePairedSplitLayoutWorkspace(
                  state.settings,
                  options.environmentId,
                  worktreeId
                )
              ) {
                seedWorktreeIds.add(worktreeId)
              }
            }
          }
          seedPairedLocalSplitLayoutsOnEnable(options.environmentId, seedWorktreeIds, state)
          options.onEnabled()
        } else {
          options.onDisabled()
        }
        return
      }
      if (!nextSeparate || !options.isLive() || options.isApplyingFrame()) {
        return
      }
      if (
        state.groupsByWorktree === previous.groupsByWorktree &&
        state.layoutByWorktree === previous.layoutByWorktree &&
        state.activeGroupIdByWorktree === previous.activeGroupIdByWorktree
      ) {
        return
      }
      for (const worktreeId of options.getGated()) {
        if (
          state.groupsByWorktree[worktreeId] !== previous.groupsByWorktree[worktreeId] ||
          state.layoutByWorktree?.[worktreeId] !== previous.layoutByWorktree?.[worktreeId] ||
          state.activeGroupIdByWorktree[worktreeId] !== previous.activeGroupIdByWorktree[worktreeId]
        ) {
          capturePairedLocalSplitLayoutFromState(options.environmentId, worktreeId, state)
        }
      }
    }
  }
}
