import { isFloatingWorkspaceId } from '../../../../../shared/workspace/identity/floating-workspace-worktree'

/** Main-window groups become framed cards only at 2+ groups; the floating panel keeps its own window chrome. */
export function isFramedTabGroupWorkspace(worktreeId: string, hasSplitGroups: boolean): boolean {
  return hasSplitGroups && !isFloatingWorkspaceId(worktreeId)
}

/** Overlay hosts sit outside the card's DOM, so they round their own bottom corners to its inner edge. */
export const FRAMED_GROUP_OVERLAY_CLASS = 'rounded-b-[calc(var(--radius-lg)-1px)]'
