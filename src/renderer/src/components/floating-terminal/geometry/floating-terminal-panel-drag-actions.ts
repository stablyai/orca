import type { MouseEvent, PointerEvent } from 'react'
import { isFloatingTerminalDragTarget } from './floating-terminal-panel-drag-target'
import type { FloatingTerminalPanelLocalState } from '../state/use-floating-terminal-panel-local-state'
import type { FloatingTerminalPanelFocusReclaim } from '../focus/use-floating-terminal-panel-focus-reclaim'
import type { FloatingTerminalPanelMaximize } from './use-floating-terminal-panel-maximize'
import type { useFloatingTerminalPanelGeometry } from './use-floating-terminal-panel-geometry'

const FLOATING_PANEL_DRAG_SURFACE = '[data-tab-group-strip-id],[data-floating-terminal-drag-handle]'

function getFloatingPanelDragSurface(target: EventTarget): Element | null {
  if (
    !(target instanceof Element) ||
    target.closest('[data-tab-id],[data-client-hosted-browser-row-id]') ||
    !isFloatingTerminalDragTarget(target.closest('svg')?.parentElement ?? target)
  ) {
    return null
  }
  return target.closest(FLOATING_PANEL_DRAG_SURFACE)
}

type FloatingTerminalPanelDragActionsInput = Pick<
  FloatingTerminalPanelLocalState,
  'maximized' | 'dragRef' | 'bounds'
> &
  Pick<FloatingTerminalPanelFocusReclaim, 'focusPanelForShortcuts'> &
  Pick<
    ReturnType<typeof useFloatingTerminalPanelGeometry>,
    'previewUserBounds' | 'commitUserBounds'
  > &
  FloatingTerminalPanelMaximize

export function createFloatingTerminalPanelDragActions({
  maximized,
  dragRef,
  bounds,
  focusPanelForShortcuts,
  previewUserBounds,
  commitUserBounds,
  toggleMaximized
}: FloatingTerminalPanelDragActionsInput) {
  const handleDragStart = (event: PointerEvent<HTMLDivElement>): void => {
    const surface = getFloatingPanelDragSurface(event.target)
    if (maximized || event.button !== 0 || !surface) {
      return
    }
    focusPanelForShortcuts()
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      bounds,
      moved: false
    }
    // Keep clicks on a strip so they still count toward its double-click after capture.
    surface.setPointerCapture(event.pointerId)
  }
  const handleDragMove = (event: PointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) {
      return
    }
    const dx = event.clientX - drag.startX
    const dy = event.clientY - drag.startY
    if (dx === 0 && dy === 0) {
      return
    }
    drag.moved = true
    previewUserBounds({
      ...drag.bounds,
      left: drag.bounds.left + dx,
      top: drag.bounds.top + dy
    })
  }
  const handleDragEnd = (event: PointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) {
      return
    }
    if (drag.moved) {
      commitUserBounds()
    }
    dragRef.current = null
  }
  const handleTitlebarDoubleClick = (event: MouseEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || !getFloatingPanelDragSurface(event.target)) {
      return
    }
    event.preventDefault()
    toggleMaximized()
  }
  return { handleDragStart, handleDragMove, handleDragEnd, handleTitlebarDoubleClick }
}
