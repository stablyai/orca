import { useLayoutEffect, useState, type RefObject } from 'react'
import { workerDockHeightObserver, workerDockScope } from './WorkerDockPill'
import { workerChipAnchor } from './worker-chip-slot'

// A row's resting height: title and age over its status line.
export const WORKER_DOCK_ROW = 52
// The half row shows there is more to scroll to.
const MAX_ROWS = 6.5
// Jump to latest (32px) and its 8px gap ride above the open panel, so the panel leaves them room.
const JUMP_ROOM = 40
const CRAMPED = 'data-worker-dock-cramped'

/** The panel list's max height: six and a half rows, or fewer when the chat above the dock is shorter, so the
 *  panel and the Jump to latest above it never run off the pane. Re-read when the pane, the dock or the
 *  task list under the panel (either lifts it as it grows) resizes. */
export function useWorkerDockCardBudget({
  root,
  chip,
  card,
  list,
  open,
  rows,
  placement
}: {
  root: RefObject<HTMLElement | null>
  chip: RefObject<HTMLElement | null>
  card: RefObject<HTMLElement | null>
  /** The panel's scrolling list: the panel's height besides it is its chrome. */
  list: RefObject<HTMLElement | null>
  open: boolean
  rows: number
  /** The slot the chip draws in: moved to another, it measures again there. */
  placement: HTMLElement | null
}): number {
  const [budget, setBudget] = useState(WORKER_DOCK_ROW * MAX_ROWS)
  useLayoutEffect(() => {
    const row = root.current
    const element = card.current
    const pane = row?.closest('[data-native-chat-root]')
    // Jump to latest's cramped state belongs to the main transcript only, not a subagent sheet.
    const scope = workerDockScope(row)
    const box = chip.current
    if (!open || !row || !element || !box || !pane || !scope) {
      return
    }
    const measure = () => {
      const paneTop = pane.getBoundingClientRect().top
      // The chip's row, not the card: the card may be dropped below it (see `drop`).
      const bottom = row.getBoundingClientRect().top
      // Besides the list: the chip and the 8px gap above it, the panel's chrome (bulk actions,
      // padding, borders), then Jump to latest's room and 8px of air.
      const chrome = box.offsetHeight + 8 + element.offsetHeight - (list.current?.offsetHeight ?? 0)
      const room = bottom - paneTop - chrome - JUMP_ROOM - 8
      const next = Math.max(WORKER_DOCK_ROW, Math.min(WORKER_DOCK_ROW * MAX_ROWS, room))
      setBudget(next)
      // Too short for one row and Jump to latest even without the air: Jump steps aside while the card is open
      // (hidden, so nothing half off the pane can be pressed) and returns when it folds.
      scope.toggleAttribute(CRAMPED, room + 8 < WORKER_DOCK_ROW)
      // Shorter still (the dock has taken the transcript's floor): the card drops over the dock
      // rather than rising past the pane's top, 4px below it.
      const drop = Math.max(0, chrome + next - (bottom - paneTop - 4))
      if (drop) {
        element.style.setProperty('translate', `0 ${drop}px`)
      } else {
        element.style.removeProperty('translate')
      }
    }
    measure()
    if (typeof ResizeObserver === 'undefined') {
      return () => {
        scope.removeAttribute(CRAMPED)
        element.style.removeProperty('translate')
      }
    }
    // The card rides the transcript's end, which rises as anything under it grows (the message box,
    // a docked task list that mounts or opens): the transcript viewport just before the chip's row
    // shrinks for all of them. The panel's chrome settles taller once a long Stop label wraps.
    const observer = workerDockHeightObserver(measure)
    const viewport = workerChipAnchor(row)?.previousElementSibling
    for (const target of [pane, viewport, element]) {
      if (target) {
        observer.observe(target)
      }
    }
    return () => {
      observer.disconnect()
      scope.removeAttribute(CRAMPED)
      element.style.removeProperty('translate')
    }
  }, [root, chip, card, list, open, rows, placement])
  return budget
}
