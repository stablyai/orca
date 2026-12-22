import { useMemo } from 'react'
import {
  isOutsideDropWindow,
  useWindowDropHighlightTracker
} from '@/lib/workspace/ownership/window-drop'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../../../../shared/worktree/host-qualified-identity'
import type { DraggedWorktreeCopies } from '../../worktree-list/drag/dragged-worktree-copies'
import {
  dropWorkspacesOutsideWindow,
  workspaceDropHighlightSource
} from '../../worktree-list/drag/sidebar-window-drop'
import type { SidebarDragPreview } from '../../worktree-list/drag/worktree-sidebar-pointer-drag-dom'

export function workspaceCopiesOfKeys(worktreeKeys: readonly string[]): DraggedWorktreeCopies {
  return worktreeKeys.map((key) => ({
    id: getWorktreeIdFromHostIdentity(key),
    hostId: getExecutionHostIdFromWorktreeHostIdentity(key)
  }))
}

/** Carries board cards past this window's edge, as a sidebar drag does. */
export function useWorkspaceKanbanCardWindowDrop(): {
  follow: (
    event: PointerEvent,
    copies: DraggedWorktreeCopies,
    lifted: SidebarDragPreview | undefined
  ) => void
  /** True when the release was outside, so no lane may take the cards. */
  drop: (event: PointerEvent, copies: DraggedWorktreeCopies) => boolean
  clear: () => void
} {
  const tracker = useWindowDropHighlightTracker()
  return useMemo(
    () => ({
      follow: (event, copies, lifted) => {
        // Between lanes the card stays in this window; its floating copy is made only once it leaves.
        const outside = isOutsideDropWindow(event.clientX, event.clientY)
        if (outside && lifted) {
          // The card is see-through, which only reads well on a lane.
          lifted.preview.style.background = 'var(--sidebar)'
        }
        tracker.update(
          event,
          outside ? workspaceDropHighlightSource(copies) : null,
          outside ? lifted : undefined
        )
      },
      drop: (event, copies) => {
        const windowDrop = dropWorkspacesOutsideWindow(event, copies)
        if (windowDrop) {
          tracker.clear(windowDrop)
        }
        return windowDrop !== false
      },
      clear: () => tracker.clear()
    }),
    [tracker]
  )
}
