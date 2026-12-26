import type { MouseEvent, PointerEvent } from 'react'
import { getFloatingTerminalDragSurface } from './floating-terminal-panel-drag-target'
import type { FloatingTerminalPanelLocalState } from '../state/use-floating-terminal-panel-local-state'
import type { FloatingTerminalPanelFocusReclaim } from '../focus/use-floating-terminal-panel-focus-reclaim'
import type { FloatingTerminalPanelMaximize } from './use-floating-terminal-panel-maximize'
import type { useFloatingTerminalPanelGeometry } from './use-floating-terminal-panel-geometry'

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
    const surface = getFloatingTerminalDragSurface(event.target)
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
    surface.setPointerCapture(event.pointerId)
  }
  const handleDragMove = (event: PointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) {
      return
    }
    // A release while the panel was closed never reached this frame; end that drag instead of following the pointer.
    if (event.buttons === 0) {
      handleDragEnd(event)
      return
    }
    const dx = event.clientX - drag.startX
    const dy = event.clientY - drag.startY
    if (!drag.moved && dx === 0 && dy === 0) {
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
    if (event.button !== 0 || !getFloatingTerminalDragSurface(event.target)) {
      return
    }
    event.preventDefault()
    toggleMaximized()
  }
  return { handleDragStart, handleDragMove, handleDragEnd, handleTitlebarDoubleClick }
}
