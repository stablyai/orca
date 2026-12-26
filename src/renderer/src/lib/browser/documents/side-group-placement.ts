import { findSiblingGroupId } from '../../../../../shared/workspace-layout/tab-groups/tab-group-layout-tree'
import type { AppState } from '@/store/types'
import { findReusableRightSplitGroupId } from '@/lib/simulator/tabs/emulator-right-split-target'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { CreateBrowserTabOptions } from '@/store/slices/browser/browser-slice-contract'

/** Where a side preview opens: always to the right of its source, whatever automatic placement would pick. */
export function rightSidePlacement(
  state: AppState,
  worktreeId: string,
  sourceGroupIdParam: string | null
): Pick<CreateBrowserTabOptions, 'targetGroupId' | 'split' | 'placementFixed'> | null {
  const sourceGroupId = sideGroupPlacement(state, worktreeId, sourceGroupIdParam)?.sourceGroupId
  if (!sourceGroupId) {
    return null
  }
  const rightGroupId = findReusableRightSplitGroupId(
    state.layoutByWorktree[worktreeId],
    sourceGroupId
  )
  // Keep paired side splits unfocused; host snapshots interpret activated empty groups as terminals.
  const activate = !runtimeEnvironmentIdOrLocalUnlessTwin(state, worktreeId)
  return {
    ...(rightGroupId
      ? { targetGroupId: rightGroupId }
      : { split: { sourceGroupId, splitDirection: 'right', activate } }),
    placementFixed: true
  }
}

/** The group a side preview targets: the source tab's group (or the active one) and its existing sibling, if any. */
export function sideGroupPlacement(
  state: AppState,
  worktreeId: string,
  sourceGroupIdParam: string | null
): { sourceGroupId: string; existingSibling: string | null } | null {
  // Use the originating tab’s group, falling back to the workspace’s active group.
  const sourceGroupId =
    sourceGroupIdParam ??
    state.activeGroupIdByWorktree[worktreeId] ??
    state.groupsByWorktree[worktreeId]?.[0]?.id ??
    null
  if (!sourceGroupId) {
    return null
  }
  const layout = state.layoutByWorktree[worktreeId] ?? null
  return {
    sourceGroupId,
    existingSibling: layout ? findSiblingGroupId(layout, sourceGroupId) : null
  }
}
