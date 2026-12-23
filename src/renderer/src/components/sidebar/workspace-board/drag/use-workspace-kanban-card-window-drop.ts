import { useMemo } from 'react'
import type { WindowDrop } from '@/lib/workspace/ownership/window-drop-answer'
import {
  isOutsideDropWindow,
  useWindowDropHighlightTracker
} from '@/lib/workspace/ownership/window-drop'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../../../../shared/worktree/host-qualified-identity'
import type { DraggedWorktreeCopies } from '../../worktree-list/drag/dragged-worktree-copies'
import { workspaceDropHighlightSource } from '../../worktree-list/drag/sidebar-window-drop'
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
  clear: (drop?: WindowDrop) => void
} {
  const tracker = useWindowDropHighlightTracker()
  return useMemo(
    () => ({
      follow: (event, copies, lifted) => {
        // Between lanes the card stays in this window; its floating copy is made only once it leaves.
        const outside = isOutsideDropWindow(event.clientX, event.clientY)
        if (lifted) {
          // The card is see-through, which only reads well on a lane.
          lifted.preview.style.background = outside ? 'var(--sidebar)' : ''
        }
        tracker.update(
          event,
          outside ? workspaceDropHighlightSource(copies) : null,
          outside ? lifted : undefined
        )
      },
      clear: (drop) => tracker.clear(drop)
    }),
    [tracker]
  )
}
