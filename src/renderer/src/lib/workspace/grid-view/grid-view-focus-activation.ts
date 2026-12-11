import { useAppStore } from '@/store'
import { activateGridCell } from './grid-view-activation'
import { getShownWorkspaceIds, gridViewStore } from './grid-view-core-store'

/** Focus this soon after a trusted press or Tab is the user's own move into a cell. */
const USER_INPUT_WINDOW_MS = 1000

let lastUserInputAt = Number.NEGATIVE_INFINITY
// The last input was a press (in that cell, or outside every cell when null), or Tab when undefined.
let lastPress: { cell: string | null } | undefined

/** A press passes the cell it landed in; Tab passes nothing, since it may move focus into any cell. */
export function noteGridUserInput(at: number = Date.now(), press?: { cell: string | null }): void {
  lastUserInputAt = at
  lastPress = press
}

/** The grid cell an element sits in: its surface or its header. */
function cellOf(target: EventTarget | null): string | null {
  if (!(target instanceof Element)) {
    return null
  }
  return (
    target.closest('[data-workspace-surface-id]')?.getAttribute('data-workspace-surface-id') ??
    target.closest('[data-grid-view-cell-header]')?.getAttribute('data-grid-view-cell-header') ??
    null
  )
}

/**
 * Input that moves focus between cells on purpose: a press, or Tab / Shift+Tab. Typing in one cell
 * must not let another cell's late autofocus (an editor finishing its load) take over.
 */
export function isCellNavigationInput(event: {
  type: string
  isTrusted: boolean
  key?: string
}): boolean {
  return event.isTrusted && (event.type === 'pointerdown' || event.key === 'Tab')
}

if (typeof window !== 'undefined') {
  const note = (event: Event): void => {
    const key = event instanceof KeyboardEvent ? event.key : undefined
    if (isCellNavigationInput({ type: event.type, isTrusted: event.isTrusted, key })) {
      noteGridUserInput(
        Date.now(),
        event.type === 'pointerdown' ? { cell: cellOf(event.target) } : undefined
      )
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
  // A press in one cell activates that cell itself; it never authorises another cell's late focus.
  const pressedElsewhere = lastPress !== undefined && lastPress.cell !== workspaceId
  if (now - lastUserInputAt > USER_INPUT_WINDOW_MS || pressedElsewhere) {
    console.warn(
      `[grid-view] focus moved into cell ${workspaceId} without user input; not activating it`,
      new Error('grid cell focus without user input').stack
    )
    return false
  }
  activateGridCell(workspaceId)
  return true
}
