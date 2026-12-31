import type { WindowDrop } from '@/lib/workspace/ownership/window-drop-answer'
import type { WorktreeReorderDropPoint } from './worktree-lineage-drag-drop'
import type React from 'react'
import type { WorkspaceStatus, WorkspaceStatusDefinition } from '#shared/worktree/types'
import type { WorktreeDragGroup } from './worktree-manual-order'
import type { WorktreeDragUnitGroup } from './worktree-drag-units'
import type { WorktreeSidebarDropPreview } from './worktree-sidebar-drop-preview'
import type { WorktreeStatusDropRequest } from './use-session'
import type { WorktreeSidebarLineageDropTarget } from './row-state'
import type { DraggedWorktreeCopies } from './dragged-worktree-copies'

export const NOOP_WORKSPACE_BOARD_DRAG_PREVIEW_CALLBACK = (): void => {}

export type WorktreeStatusDropAtIndexArgs = {
  worktreeIds: readonly string[]
  status: WorkspaceStatus
  dropIndex: number
  groups: readonly WorktreeDragGroup[]
  sourceGroupKey?: string
  draggedCopies?: DraggedWorktreeCopies
}

export type ShouldShowWorkspaceBoardDropIndicator = (
  worktreeIds: readonly string[],
  status: WorkspaceStatus,
  draggedCopies?: DraggedWorktreeCopies
) => boolean

export type WorktreeReorderArgs = {
  groups: readonly WorktreeDragGroup[]
  sourceGroupKey: string
  /** Host identities, as the sidebar's drag groups key their members. */
  draggedKeys: readonly string[]
  dropIndex: number
  draggedCopies?: DraggedWorktreeCopies
}

export type WorktreeDropCommitContext = {
  scrollRef: React.RefObject<HTMLDivElement | null>
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
  getWorktreeDragGroups: () => readonly WorktreeDragGroup[]
  getWorktreeDragUnitGroups: () => readonly WorktreeDragUnitGroup[]
  computeWorktreeDrop: (pointerY: number) => WorktreeSidebarDropPreview | null
  computeWorktreeStatusDrop: (
    request: WorktreeStatusDropRequest
  ) => WorktreeSidebarDropPreview | null
  refreshWorktreeDragSession: () => boolean
  getEligibleLineageDropTarget: (
    target: WorktreeSidebarLineageDropTarget,
    pickedCopies: DraggedWorktreeCopies
  ) => WorktreeSidebarLineageDropTarget
  commitWorktreeLineageParentDrop: (
    pickedCopies: DraggedWorktreeCopies,
    parentIdentity: string
  ) => boolean
  captureParentRetention?: (
    point: WorktreeReorderDropPoint | undefined,
    pickedCopies: DraggedWorktreeCopies,
    sourceGroupKey: string
  ) => WorktreeReorderDropPoint | undefined
  clearReorderedWorktreeParents: (args: {
    draggedIds: readonly string[]
    sourceGroupKey: string
    /** Host-qualified, so a folder workspace's child unnests on its own machine. */
    pickedCopies?: DraggedWorktreeCopies
    /** Where it dropped: a folder's child dropped inside its folder's card reorders, not unnests. */
    dropPoint?: WorktreeReorderDropPoint
  }) => void
  /** With a window drop, the list stays as it was let go until that is answered. */
  clearWorktreeDrag: (windowDrop?: WindowDrop) => void
  onMoveWorktreesToStatus: (
    worktreeIds: readonly string[],
    status: WorkspaceStatus,
    draggedCopies?: DraggedWorktreeCopies
  ) => void
  onMoveWorktreesToStatusAtIndex: (args: WorktreeStatusDropAtIndexArgs) => void
  onReorderWorktrees: (args: WorktreeReorderArgs) => void
  onPinWorktrees: (worktreeIds: readonly string[], draggedCopies?: DraggedWorktreeCopies) => void
  /** Adds the tag with this case-insensitive key to the dropped workspaces (host-qualified identities). */
  onTagWorktrees: (identities: readonly string[], tagKey: string) => void
}
