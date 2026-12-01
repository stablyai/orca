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

/** Hover intent over the pill and its panel, one zone (the panel bridges the gap to the pill): a
 *  mouse resting on the pill opens the panel; leaving the zone closes it after a beat, unless a
 *  click opened it. */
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
  const byHover = useRef(false)
  const cancel = () => {
    if (timer.current) {
      clearTimeout(timer.current)
      timer.current = null
    }
  }
  const open = useLatestHandler(() => {
    timer.current = null
    byHover.current = true
    onOpen()
  })
  const close = useLatestHandler(() => {
    timer.current = null
    const element = root.current
    // A keyboard user inside the panel, or a row's dialog, keeps it open.
    if (
      !element ||
      element.querySelector(':focus-visible:not([data-worker-dock-pill])') ||
      heldOpen(element)
    ) {
      return
    }
    byHover.current = false
    onClose()
  })
  const escape = useLatestHandler(() => {
    cancel()
    byHover.current = false
    onClose()
  })
  useEffect(() => {
    if (!expanded) {
      byHover.current = false
      return
    }
    // Opened by the pointer while focus stays elsewhere: Escape closes it first, before the message
    // box takes Escape (to stop a turn), unless a dialog or menu is open to take it.
    const key = (event: KeyboardEvent) => {
      if (
        event.key === 'Escape' &&
        byHover.current &&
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
      cancel()
      if (expanded && byHover.current) {
        timer.current = setTimeout(close, WORKER_DOCK_CLOSE_DELAY)
      }
    },
    /** A press on the pill toggles the panel; one it opens stays until closed. */
    press() {
      cancel()
      byHover.current = false
    }
  }
}
