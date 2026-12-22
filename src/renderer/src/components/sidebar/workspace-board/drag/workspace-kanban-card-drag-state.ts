import type { DraggedWorktreeCopies } from '../../worktree-list/drag/dragged-worktree-copies'
import type { SidebarDragPreview } from '../../worktree-list/drag/worktree-sidebar-pointer-drag-dom'
import type { WorkspaceKanbanCardTrackedDropTarget } from './workspace-kanban-card-pointer-drag-dom'

export type WorkspaceKanbanCardDrag = {
  pointerId: number
  startX: number
  startY: number
  currentX: number
  currentY: number
  worktreeIds: string[]
  worktreeIdentities: string[]
  worktreeKeys: string[]
  copies: DraggedWorktreeCopies
  sourceCard: HTMLElement
  preview: HTMLElement | null
  lifted: SidebarDragPreview | undefined
  previewOffsetX: number
  previewOffsetY: number
  started: boolean
  frameId: number | null
  latestDropTarget: WorkspaceKanbanCardTrackedDropTarget | null
}
