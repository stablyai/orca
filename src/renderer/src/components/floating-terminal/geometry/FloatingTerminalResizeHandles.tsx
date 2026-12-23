import { useRef } from 'react'
import type { FloatingTerminalPanelBounds } from './floating-terminal-panel-bounds'
import {
  resizeFloatingTerminalBounds,
  type FloatingTerminalResizeEdge
} from './floating-terminal-panel-resize-bounds'

const RESIZE_HANDLES = [
  ['n', 'top-0 left-2 right-2 h-2 cursor-n-resize'],
  ['s', 'bottom-0 left-2 right-2 h-2 cursor-s-resize'],
  ['w', 'left-0 top-2 bottom-2 w-2 cursor-w-resize'],
  // Match the surface's 4px right inset so xterm's 7px scrollbar stays clear inside the panel.
  ['e', 'right-0 top-2 bottom-2 w-1 cursor-e-resize'],
  ['nw', 'left-0 top-0 size-3 cursor-nw-resize'],
  ['ne', 'right-0 top-0 size-3 cursor-ne-resize'],
  ['sw', 'left-0 bottom-0 size-3 cursor-sw-resize'],
  ['se', 'right-0 bottom-0 size-3 cursor-se-resize']
] as const satisfies readonly (readonly [FloatingTerminalResizeEdge, string])[]

type FloatingTerminalResizeHandlesProps = {
  bounds: FloatingTerminalPanelBounds
  onPreviewBounds: (bounds: FloatingTerminalPanelBounds) => void
  onCommitBounds: () => void
}

export function FloatingTerminalResizeHandles({
  bounds,
  onPreviewBounds,
  onCommitBounds
}: FloatingTerminalResizeHandlesProps): React.JSX.Element {
  const resizeRef = useRef<{
    pointerId: number
    edge: FloatingTerminalResizeEdge
    startX: number
    startY: number
    bounds: FloatingTerminalPanelBounds
    moved: boolean
  } | null>(null)

  const handleResizeStart =
    (edge: FloatingTerminalResizeEdge) =>
    (event: React.PointerEvent<HTMLDivElement>): void => {
      if (event.button !== 0) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      resizeRef.current = {
        pointerId: event.pointerId,
        edge,
        startX: event.clientX,
        startY: event.clientY,
        bounds,
        moved: false
      }
      event.currentTarget.setPointerCapture(event.pointerId)
    }

  const handleResizeMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    const resize = resizeRef.current
    if (!resize || resize.pointerId !== event.pointerId) {
      return
    }
    const dx = event.clientX - resize.startX
    const dy = event.clientY - resize.startY
    if (dx === 0 && dy === 0) {
      return
    }
    resize.moved = true
    onPreviewBounds(resizeFloatingTerminalBounds(resize.bounds, resize.edge, dx, dy))
  }

  const handleResizeEnd = (event: React.PointerEvent<HTMLDivElement>): void => {
    const resize = resizeRef.current
    if (!resize || resize.pointerId !== event.pointerId) {
      return
    }
    if (resize.moved) {
      onCommitBounds()
    }
    resizeRef.current = null
  }

  return (
    <>
      {RESIZE_HANDLES.map(([edge, className]) => (
        <div
          key={edge}
          className={`absolute z-10 ${className}`}
          data-floating-terminal-no-drag
          onPointerDown={handleResizeStart(edge)}
          onPointerMove={handleResizeMove}
          onPointerUp={handleResizeEnd}
          onPointerCancel={handleResizeEnd}
        />
      ))}
    </>
  )
}
