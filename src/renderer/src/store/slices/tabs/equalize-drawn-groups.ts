import type { TabGroupLayoutNode } from '#shared/workspace-layout/tab-groups/tab-types'
import { equalizeChangedGroups } from '#shared/workspace-layout/tab-groups/equalize-changed-groups'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import type { AppState } from '@/store/types'

/** Sizes groups drawn before main answers as main will; a paired server goes by its own setting. */
export function equalizeDrawnGroups(
  state: AppState,
  worktreeId: string,
  layout: TabGroupLayoutNode
): TabGroupLayoutNode {
  return state.settings?.autoEqualizeTabGroups &&
    runtimeEnvironmentIdUnlessTwin(state, worktreeId) === null
    ? equalizeChangedGroups(state.layoutByWorktree[worktreeId], layout)
    : layout
}
