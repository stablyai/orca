import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import type React from 'react'
import { AppRailEdgeLip } from '@/components/app-rail/AppRailEdgeLip'
import { useAppRailAutoHide } from '@/components/app-rail/use-app-rail-auto-hide'
import { setWorkspaceListPeeking } from '@/components/app-rail/workspace-list-peek'
import { cn } from '@/lib/class-names'
import { isEditableTarget } from '@/lib/text-input/focus/editable-target'

// Surfaces opened from the list are portaled outside it, and their triggers do not all report an open state.
const OPEN_LIST_SURFACE_SELECTOR = [
  '[role="menu"][data-state="open"]',
  '[data-slot="popover-content"][data-state="open"]',
  // Only under the pointer: a card open beside a resting pointer must not keep a list the shortcut collapsed.
  '[data-slot="hover-card-content"][data-state="open"]:hover',
  '[data-slot="dialog-content"][data-state="open"]',
  '[data-workspace-board-from-list]',
  // Not while it closes, or the shortcut that closes it would leave the list out.
  '[data-agent-dashboard-sheet][data-state="open"]'
].join(',')

/**
 * The left column's box and the hover region of an auto-hidden workspace list: rail, list and left titlebar count as
 * one, so crossing between them never hides the list.
 * Why its own component: it mounts with the box, so the hook never listens on a box a page switch replaced.
 */
export function LeftColumnFrame({
  listAutoHidden,
  lipShown,
  belowHeader,
  children,
  ...props
}: Omit<React.ComponentProps<'div'>, 'ref'> & {
  listAutoHidden: boolean
  lipShown: boolean
  /** The left titlebar is mounted above the list; the lip leaves its controls free. */
  belowHeader: boolean
}): React.JSX.Element {
  const columnRef = useRef<HTMLDivElement | null>(null)
  const pressedRef = useRef(false)
  const clickedRef = useRef(false)
  useEffect(() => {
    if (!listAutoHidden) {
      return
    }
    // A row drag or a width resize that began here keeps the list out wherever the pointer goes. Window capture,
    // because the row drag stops its own events there.
    const press = (event: PointerEvent): void => {
      pressedRef.current =
        event.target instanceof Node && columnRef.current?.contains(event.target) === true
      clickedRef.current = clickedRef.current || pressedRef.current
    }
    const release = (): void => {
      pressedRef.current = false
    }
    window.addEventListener('pointerdown', press, true)
    window.addEventListener('pointerup', release, true)
    window.addEventListener('pointercancel', release, true)
    return () => {
      release()
      window.removeEventListener('pointerdown', press, true)
      window.removeEventListener('pointerup', release, true)
      window.removeEventListener('pointercancel', release, true)
    }
  }, [listAutoHidden])
  const isHeld = useCallback(
    (keyboardFocused = false) =>
      pressedRef.current ||
      document.querySelector(OPEN_LIST_SURFACE_SELECTOR) !== null ||
      // Escape hands focus back from a menu or rename the mouse opened. That focus holds the list only in a text field.
      (keyboardFocused && (!clickedRef.current || isEditableTarget(document.activeElement))),
    []
  )
  const { peeking, lipHandlers, navHandlers } = useAppRailAutoHide(
    listAutoHidden,
    columnRef,
    isHeld
  )
  const listShown = lipShown && peeking
  useLayoutEffect(() => {
    setWorkspaceListPeeking(listShown)
    return () => setWorkspaceListPeeking(false)
  }, [listShown])
  return (
    <div
      ref={columnRef}
      // main.css slides the list, and an auto-hidden rail with it, by this state.
      data-workspace-list-auto-hide={listAutoHidden ? (peeking ? 'peeking' : 'hidden') : undefined}
      {...props}
      onKeyDownCapture={(event) => {
        clickedRef.current = clickedRef.current && event.key !== 'Tab'
      }}
      onFocusCapture={(event) => {
        clickedRef.current = clickedRef.current && peeking
        // Tabbing through the titlebar or the rail must not bring the list out.
        if (event.target.closest('[data-floating-workspace-list]')) {
          navHandlers.onFocusCapture?.(event)
        }
      }}
      onBlurCapture={navHandlers.onBlurCapture}
    >
      {children}
      {lipShown ? (
        <AppRailEdgeLip
          // Kept active under the list: a lip gone inert before the list arrives counts as leaving, and the list flickers.
          active
          className={cn(peeking ? 'z-29' : 'z-32', belowHeader && 'top-(--app-header-height)')}
          handlers={lipHandlers}
        />
      ) : null}
    </div>
  )
}
