import { useAppStoreFields, useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { gridCellHost } from '@/lib/workspace/grid-view/grid-view-core-store'
import { selectWorkspaceShowsUnread } from '@/components/sidebar/workspace-card/slots/worktree-card-slot-rollup'
import { lineageFields } from '@/components/sidebar/workspace-card/activity/worktree-agent-rows-projection'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'

/** Everything the cell's unread rule reads: the workspace catalog and the sidebar's lineage inputs. */
export const GRID_CELL_UNREAD_FIELDS = [
  ...lineageFields,
  'worktreesByRepo',
  'folderWorkspaces',
  'repos',
  'projectGroups',
  'detectedWorktreesByRepo',
  'floatingWorkspacePath'
] as const
type GridCellUnreadState = Pick<AppState, (typeof GRID_CELL_UNREAD_FIELDS)[number]>

/** The sidebar's own unread rule for a cell's workspace, on the host the cell was added from. */
export function selectGridCellShowsUnread(
  state: GridCellUnreadState,
  workspaceId: string
): boolean {
  const workspace = findKnownWorktreeById(state, workspaceId, gridCellHost(workspaceId))
  return workspace ? selectWorkspaceShowsUnread(state, workspace) : false
}

/** Agent output in the cell not read since it was last the active cell. */
export function useGridCellUnread(workspaceId: string): boolean {
  return useAppStoreFields(GRID_CELL_UNREAD_FIELDS, (state) =>
    selectGridCellShowsUnread(state, workspaceId)
  )
}

/** useGridCellUnread for a workspace that may not be a cell: no subscription while it is not. */
export function useGridCellUnreadWhen(isCell: boolean, workspaceId: string | null): boolean {
  return useAppStoreFieldsWhen(
    isCell && workspaceId !== null,
    GRID_CELL_UNREAD_FIELDS,
    (state) => (workspaceId === null ? false : selectGridCellShowsUnread(state, workspaceId)),
    false
  )
}
