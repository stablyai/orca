import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { gridCellHost } from '@/lib/workspace/grid-view/grid-view-core-store'
import { selectWorkspaceShowsUnread } from '@/components/sidebar/workspace-card/slots/worktree-card-slot-rollup'

/** The sidebar's own unread rule for a cell's workspace, on the host the cell was added from. */
export function selectGridCellShowsUnread(state: AppState, workspaceId: string): boolean {
  const workspace = state.getKnownWorktreeById(workspaceId, gridCellHost(workspaceId))
  return workspace ? selectWorkspaceShowsUnread(state, workspace) : false
}

/** Agent output in the cell not read since it was last the active cell. */
export function useGridCellUnread(workspaceId: string): boolean {
  return useAppStore((state) => selectGridCellShowsUnread(state, workspaceId))
}
