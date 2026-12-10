import { useAppStore } from '@/store'
import { activateGridCell } from './grid-view-activation'
import { getShownWorkspaceIds, gridViewStore } from './grid-view-core-store'

/** Focus this soon after a trusted press or key (a click, Tab) is the user's own move into a cell. */
const USER_INPUT_WINDOW_MS = 1000

let lastUserInputAt = Number.NEGATIVE_INFINITY

export function noteGridUserInput(at: number = Date.now()): void {
  lastUserInputAt = at
}

if (typeof window !== 'undefined') {
  const note = (event: Event): void => {
    if (event.isTrusted) {
      noteGridUserInput()
    }
  }
  window.addEventListener('pointerdown', note, true)
  window.addEventListener('keydown', note, true)
}

/**
 * Focus arriving in a grid cell makes it the active one only when the user just pressed or typed (a
 * click, Tab, assistive tech moving focus with a key). Focus that moves by itself (a terminal
 * restoring, a deferred focus request, output) must never switch the active cell; it is logged.
 */
export function activateGridCellFromFocus(workspaceId: string, now: number = Date.now()): boolean {
  const { activeWorktreeId } = useAppStore.getState()
  // Focus inside the active cell (its terminal restoring, a deferred focus) changes nothing, and
  // outside a grid on screen (grid view off or closed) focus behaves as it always has.
  if (
    activeWorktreeId === workspaceId ||
    !getShownWorkspaceIds(gridViewStore.getState(), activeWorktreeId).includes(workspaceId)
  ) {
    return true
  }
  if (now - lastUserInputAt > USER_INPUT_WINDOW_MS) {
    console.warn(
      `[grid-view] focus moved into cell ${workspaceId} without user input; not activating it`,
      new Error('grid cell focus without user input').stack
    )
    return false
  }
  activateGridCell(workspaceId)
  return true
}
