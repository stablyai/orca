import { useEffect, useRef, useState, type RefObject } from 'react'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { usePrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import { workerDockScope } from './WorkerDockPill'
import type { WorkerDockRowView } from './WorkerDockRow'

// A pointer passing over the pill on its way elsewhere does not open the panel.
export const WORKER_DOCK_OPEN_DELAY = 150
export const WORKER_DOCK_CLOSE_DELAY = 240
// Matches the panel's exit animation (duration-150).
const EXIT_MS = 150
// A row's dialog or menu is portalled out of the dock: one focus moved into from the dock keeps a
// keyboard-opened panel. Pointer leave ignores dialogs.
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

/** How the panel opened: a mouse resting on the pill (closes once the pointer is off the pill and
 *  panel, whatever happened meanwhile), a pointer press on it (pinned until dismissed), or a key on
 *  it (kept while focus is in the dock or in a dialog opened from it). */
type WorkerDockOpener = 'hover' | 'press' | 'key'

const pointer = (event: { pointerType: string }) =>
  event.pointerType === 'mouse' || event.pointerType === 'pen'

/** Hover intent over the pill and its panel, one zone (the panel bridges the gap to the pill), and
 *  the one owner of when the panel closes by itself: a mouse resting on the pill opens it, and
 *  leaving the zone closes it after a beat. A press on the pill pins what it opens until dismissed;
 *  a key's stays while focus is in the dock. */
export function useWorkerDockHoverIntent({
  root,
  shown,
  placement,
  expanded,
  onOpen,
  onClose,
  onEnter,
  onLeave,
  onOpenRow
}: {
  root: RefObject<HTMLElement | null>
  /** The pill is drawn: hidden under the pointer, it never reports the pointer leaving. */
  shown: boolean
  /** The slot the chip draws in: moved to another, this pane's Jump to latest is looked up again. */
  placement: HTMLElement | null
  expanded: boolean
  onOpen: () => void
  onClose: () => void
  /** Every pointer's entry and exit, touch included. */
  onEnter: () => void
  onLeave: () => void
  onOpenRow: (row: WorkerDockRowView, opener: HTMLElement) => void
}) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const opener = useRef<WorkerDockOpener | null>(null)
  // The pointer on the dock, or on Jump to latest above the open panel: each reports its own leave.
  const pointerInside = useRef(false)
  const pointerOnJump = useRef(false)
  const inside = () => pointerInside.current || pointerOnJump.current
  // A dialog or menu focus moved into straight from the dock: a row's, not the page's (a tour card).
  const dockDialog = useRef<Element | null>(null)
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
  const dismiss = useLatestHandler(() => {
    cancel()
    opener.current = null
    onClose()
  })
  const settle = useLatestHandler(() => {
    timer.current = null
    const element = root.current
    if (!element || inside()) {
      return
    }
    const active = document.activeElement
    const dialog = dockDialog.current
    if (
      opener.current === 'key' &&
      (element.contains(active) || (dialog?.isConnected && dialog.contains(active)))
    ) {
      return
    }
    dismiss()
  })
  // Each time something that holds the panel lets go, it closes a beat later unless another holds.
  const recheck = useLatestHandler(() => {
    cancel()
    if (expanded && (opener.current === 'hover' || opener.current === 'key')) {
      timer.current = setTimeout(settle, WORKER_DOCK_CLOSE_DELAY)
    }
  })
  useEffect(() => {
    if (!expanded) {
      // Closed some other way (outside press, Escape, the pill): no close is left to run.
      if (opener.current) {
        cancel()
      }
      opener.current = null
      dockDialog.current = null
      return
    }
    // Opened or pinned by the pointer while focus stays elsewhere: Escape closes it first, before the
    // message box takes Escape (to stop a turn), unless a dialog or menu is open to take it. A pinned
    // one takes it only from focus in its own pane; a hovered one is under the pointer.
    const key = (event: KeyboardEvent) => {
      const element = root.current
      if (
        event.key !== 'Escape' ||
        isImeOwnedKeyboardEvent(event) ||
        (opener.current !== 'hover' && opener.current !== 'press') ||
        !element ||
        element.contains(document.activeElement) ||
        heldOpen(element)
      ) {
        return
      }
      if (
        opener.current === 'press' &&
        document.activeElement?.closest('[data-native-chat-root]') !==
          element.closest('[data-native-chat-root]')
      ) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      dismiss()
    }
    // A keyboard-opened panel follows focus: into the dock, into a dialog opened from it, or away
    // (a dialog closing moves focus too).
    const focusMoved = (event: FocusEvent) => {
      if (opener.current !== 'key') {
        return
      }
      if (event.type === 'focusin' && event.target instanceof Element) {
        const dialog = event.target.closest(KEEPS_OPEN)
        const from = event.relatedTarget
        if (
          dialog &&
          from instanceof Node &&
          (root.current?.contains(from) || dockDialog.current?.contains(from))
        ) {
          dockDialog.current = dialog
        }
      }
      if (!inside()) {
        recheck()
      }
    }
    document.addEventListener('keydown', key, true)
    document.addEventListener('focusin', focusMoved, true)
    document.addEventListener('focusout', focusMoved, true)
    return () => {
      document.removeEventListener('keydown', key, true)
      document.removeEventListener('focusin', focusMoved, true)
      document.removeEventListener('focusout', focusMoved, true)
    }
  }, [expanded, dismiss, recheck, root])
  useEffect(() => {
    if (shown) {
      return
    }
    // Hidden under the pointer: no leave will come, and nothing is left to open or keep open.
    pointerInside.current = false
    pointerOnJump.current = false
    cancel()
    if (expanded && (opener.current === 'hover' || opener.current === 'key')) {
      dismiss()
    }
  }, [shown, expanded, dismiss])
  useEffect(() => cancel, [])
  const enterZone = (event: { pointerType: string }, zone: RefObject<boolean>) => {
    onEnter()
    if (!pointer(event)) {
      return
    }
    zone.current = true
    cancel()
    if (!expanded) {
      timer.current = setTimeout(open, WORKER_DOCK_OPEN_DELAY)
    }
  }
  const leaveZone = (event: { pointerType: string }, zone: RefObject<boolean>) => {
    onLeave()
    if (!pointer(event)) {
      return
    }
    zone.current = false
    recheck()
  }
  const enter = useLatestHandler((event: { pointerType: string }) =>
    enterZone(event, pointerInside)
  )
  const leave = useLatestHandler((event: { pointerType: string }) =>
    leaveZone(event, pointerInside)
  )
  const enterJump = useLatestHandler((event: PointerEvent) => enterZone(event, pointerOnJump))
  const leaveJump = useLatestHandler((event: PointerEvent) => leaveZone(event, pointerOnJump))
  // Jump to latest rides just above the open panel: the pointer on it is still in the zone, so
  // reaching for it never closes the panel out from under it.
  useEffect(() => {
    const jump =
      expanded && shown
        ? workerDockScope(root.current)?.querySelector<HTMLElement>(
            '[data-native-chat-jump-latest]'
          )
        : null
    if (!jump) {
      return
    }
    jump.addEventListener('pointerenter', enterJump)
    jump.addEventListener('pointerleave', leaveJump)
    return () => {
      jump.removeEventListener('pointerenter', enterJump)
      jump.removeEventListener('pointerleave', leaveJump)
      // Its leave can no longer arrive (closed, or the chip moved to another slot's button).
      if (pointerOnJump.current) {
        pointerOnJump.current = false
        recheck()
      }
    }
  }, [expanded, shown, placement, root, enterJump, leaveJump, recheck])
  const openRow = useLatestHandler((row: WorkerDockRowView, element: HTMLElement) => {
    // An agent's view covers the dock, so the panel waits under it as if pressed open; a worker
    // opens elsewhere.
    if (row.kind === 'agent') {
      cancel()
      if (opener.current === 'hover') {
        opener.current = 'press'
      }
    }
    onOpenRow(row, element)
  })
  return {
    enter,
    leave,
    openRow,
    /** A press on the pill toggles the panel: a pointer's pins what it opens, a key's is kept while
     *  focus stays in the dock. A pointer's press on a hover-opened panel pins it instead; returns
     *  whether the panel should toggle. */
    press(by: 'pointer' | 'key'): boolean {
      cancel()
      if (expanded && by === 'pointer' && opener.current === 'hover') {
        opener.current = 'press'
        return false
      }
      opener.current = expanded ? null : by === 'key' ? 'key' : 'press'
      return true
    }
  }
}
