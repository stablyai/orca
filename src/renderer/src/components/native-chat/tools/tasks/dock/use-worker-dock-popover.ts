import { useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { usePrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'

// A pointer passing over the pill on its way elsewhere does not open the panel.
export const WORKER_DOCK_OPEN_DELAY = 150
export const WORKER_DOCK_CLOSE_DELAY = 240
// Matches the panel's exit animation (duration-150).
const EXIT_MS = 150
// A row's dialog or menu is portalled out of the dock, so leaving the dock to use it must not close it.
const KEEPS_OPEN = '[role="dialog"],[role="alertdialog"],[role="menu"]'

/** A dialog or menu open in this pane, or portalled outside every pane; one in another pane's
 *  chat (its subagent sheet) is that pane's business. */
function heldOpen(root: Element): boolean {
  const pane = root.closest('[data-native-chat-root]')
  return [...document.querySelectorAll(KEEPS_OPEN)].some((element) => {
    const owner = element.closest('[data-native-chat-root]')
    return owner === null || owner === pane
  })
}

/** Whether the panel is drawn: while open, and through its exit animation once closed. */
export function useWorkerDockPresence(open: boolean): boolean {
  const reduced = usePrefersReducedMotion()
  const [leaving, setLeaving] = useState(false)
  const [previous, setPrevious] = useState(open)
  if (previous !== open) {
    setPrevious(open)
    setLeaving(!open && !reduced)
  }
  useEffect(() => {
    if (!leaving) {
      return
    }
    const timer = setTimeout(() => setLeaving(false), EXIT_MS)
    return () => clearTimeout(timer)
  }, [leaving])
  return open || leaving
}

/** How the panel opened: a mouse resting on the pill, a pointer press on it (pinned until dismissed),
 *  or a key on it (kept while focus stays in the dock). */
type WorkerDockOpener = 'hover' | 'press' | 'key'

/** Hover intent over the pill and its panel, one zone (the panel bridges the gap to the pill), and
 *  the one owner of when the panel closes by itself: a mouse resting on the pill opens it; once the
 *  pointer is off the zone, focus is out of it and no row dialog is open, it closes after a beat. A
 *  press on the pill pins what it opens until dismissed. */
export function useWorkerDockHoverIntent({
  root,
  expanded,
  onOpen,
  onClose,
  onEnter,
  onLeave
}: {
  root: RefObject<HTMLElement | null>
  expanded: boolean
  onOpen: () => void
  onClose: () => void
  /** Every pointer's entry and exit, touch included. */
  onEnter: () => void
  onLeave: () => void
}) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const opener = useRef<WorkerDockOpener | null>(null)
  const pointerInside = useRef(false)
  const cancel = () => {
    if (timer.current) {
      clearTimeout(timer.current)
      timer.current = null
    }
  }
  const open = useLatestHandler(() => {
    timer.current = null
    opener.current = 'hover'
    onOpen()
  })
  const settle = useLatestHandler(() => {
    timer.current = null
    const element = root.current
    if (!element || pointerInside.current) {
      return
    }
    // A row's dialog or menu, portalled outside the dock, closes without any dock event: look again.
    if (heldOpen(element)) {
      timer.current = setTimeout(settle, WORKER_DOCK_CLOSE_DELAY)
      return
    }
    // A keyboard user anywhere in the dock keeps it; over a hover-opened panel, only one inside it
    // (a mouse press focuses the pill and rows without showing focus).
    const focused =
      opener.current === 'key'
        ? element.contains(document.activeElement)
        : element.querySelector(':focus-visible:not([data-worker-dock-pill])') !== null
    if (!focused) {
      opener.current = null
      onClose()
    }
  })
  // Each time something that holds the panel lets go, it closes a beat later unless another holds.
  const recheck = () => {
    cancel()
    if (expanded && (opener.current === 'hover' || opener.current === 'key')) {
      timer.current = setTimeout(settle, WORKER_DOCK_CLOSE_DELAY)
    }
  }
  const escape = useLatestHandler(() => {
    cancel()
    opener.current = null
    onClose()
  })
  useEffect(() => {
    if (!expanded) {
      // Closed some other way (outside press, Escape, the pill): no close is left to run.
      if (opener.current) {
        cancel()
      }
      opener.current = null
      return
    }
    // Opened by the pointer while focus stays elsewhere: Escape closes it first, before the message
    // box takes Escape (to stop a turn), unless a dialog or menu is open to take it.
    const key = (event: KeyboardEvent) => {
      if (
        event.key === 'Escape' &&
        opener.current === 'hover' &&
        root.current &&
        !root.current.contains(document.activeElement) &&
        !heldOpen(root.current)
      ) {
        event.preventDefault()
        event.stopPropagation()
        escape()
      }
    }
    document.addEventListener('keydown', key, true)
    return () => document.removeEventListener('keydown', key, true)
  }, [expanded, escape, root])
  useEffect(() => cancel, [])
  const pointer = (event: PointerEvent) =>
    event.pointerType === 'mouse' || event.pointerType === 'pen'
  return {
    enter(event: PointerEvent) {
      onEnter()
      if (!pointer(event)) {
        return
      }
      pointerInside.current = true
      cancel()
      if (!expanded) {
        timer.current = setTimeout(open, WORKER_DOCK_OPEN_DELAY)
      }
    },
    leave(event: PointerEvent) {
      onLeave()
      if (!pointer(event)) {
        return
      }
      pointerInside.current = false
      recheck()
    },
    /** Focus moved into, within or out of the dock. */
    focusMoved() {
      if (!pointerInside.current) {
        recheck()
      }
    },
    /** A press on the pill toggles the panel: a pointer's pins what it opens, a key's is kept while
     *  focus stays in the dock. */
    press(by: 'pointer' | 'key') {
      cancel()
      opener.current = expanded ? null : by === 'key' ? 'key' : 'press'
    }
  }
}
