/** Marks the Workspace board's open controls (sidebar toolbar, bottom rail) as drag hover targets. */
export const WORKSPACE_BOARD_TOGGLE_ATTRIBUTE = 'data-workspace-board-toggle'

/** How long a dragged row rests on a board control before the board opens for it. */
export const WORKSPACE_BOARD_BUTTON_DWELL_MS = 300

export type BoardPreviewDrag = {
  active: boolean
  currentX: number
  currentY: number
  workspaceBoardDragPreviewRequested: boolean
  workspaceBoardButtonDwellTimer: ReturnType<typeof setTimeout> | null
}

export function isPointOverWorkspaceBoardToggle(x: number, y: number): boolean {
  return document
    .elementsFromPoint(x, y)
    .some((element) => element.closest(`[${WORKSPACE_BOARD_TOGGLE_ATTRIBUTE}]`) !== null)
}

export function cancelWorkspaceBoardButtonDwell(drag: BoardPreviewDrag): void {
  if (drag.workspaceBoardButtonDwellTimer !== null) {
    clearTimeout(drag.workspaceBoardButtonDwellTimer)
    drag.workspaceBoardButtonDwellTimer = null
  }
}

/**
 * Opens the board's drop preview for a sidebar row drag, as soon as the drag starts. With the grid view
 * available the grid is the default drop target, so the board opens only once the pointer rests on a
 * board control; a board already open is left as it is.
 */
export function requestBoardPreviewForDrag(args: {
  drag: BoardPreviewDrag
  boardShown: boolean
  gridViewAvailable: boolean
  isOverBoardToggle: (x: number, y: number) => boolean
  startPreview: () => void
}): void {
  const { drag } = args
  if (drag.workspaceBoardDragPreviewRequested || args.boardShown) {
    cancelWorkspaceBoardButtonDwell(drag)
    return
  }
  const request = (): void => {
    drag.workspaceBoardDragPreviewRequested = true
    args.startPreview()
  }
  if (!args.gridViewAvailable) {
    request()
    return
  }
  if (!args.isOverBoardToggle(drag.currentX, drag.currentY)) {
    cancelWorkspaceBoardButtonDwell(drag)
    return
  }
  // A pointer that stops on the control sends no more moves, so a timer finishes the dwell.
  drag.workspaceBoardButtonDwellTimer ??= setTimeout(() => {
    drag.workspaceBoardButtonDwellTimer = null
    if (
      drag.active &&
      !drag.workspaceBoardDragPreviewRequested &&
      args.isOverBoardToggle(drag.currentX, drag.currentY)
    ) {
      request()
    }
  }, WORKSPACE_BOARD_BUTTON_DWELL_MS)
}
