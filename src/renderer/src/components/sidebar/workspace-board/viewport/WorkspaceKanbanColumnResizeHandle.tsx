import {
  WORKSPACE_BOARD_COLUMN_WIDTH_MAX,
  WORKSPACE_BOARD_COLUMN_WIDTH_MIN
} from '#shared/workspace/status/workspace-statuses'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'

/** The lane's right edge: dragging it or its arrow keys resize every column of the board. */
export function WorkspaceKanbanColumnResizeHandle({
  columnWidth,
  isResizing,
  onResizeStart,
  onResizeKeyDown
}: {
  columnWidth: number
  isResizing: boolean
  onResizeStart: (event: React.PointerEvent<HTMLElement>) => void
  onResizeKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      data-workspace-board-column-resize-handle=""
      role="separator"
      aria-orientation="vertical"
      aria-label={t(
        'auto.components.sidebar.WorkspaceKanbanStatusLane.3611d1ae7f',
        'Resize workspace board columns'
      )}
      aria-valuemin={WORKSPACE_BOARD_COLUMN_WIDTH_MIN}
      aria-valuemax={WORKSPACE_BOARD_COLUMN_WIDTH_MAX}
      aria-valuenow={columnWidth}
      tabIndex={0}
      className={cn(
        'group absolute right-0 top-0 z-20 h-9 w-2 cursor-col-resize outline-none',
        'focus-visible:ring-1 focus-visible:ring-worktree-sidebar-ring',
        isResizing && 'cursor-col-resize'
      )}
      onPointerDown={onResizeStart}
      onKeyDown={onResizeKeyDown}
      onClick={(event) => event.stopPropagation()}
    >
      <span
        className={cn(
          'absolute inset-y-2 left-1/2 w-px -translate-x-1/2 rounded-full bg-transparent transition-colors',
          'group-hover:bg-worktree-sidebar-ring/55 group-focus-visible:bg-worktree-sidebar-ring',
          isResizing && 'bg-worktree-sidebar-ring'
        )}
      />
    </div>
  )
}
