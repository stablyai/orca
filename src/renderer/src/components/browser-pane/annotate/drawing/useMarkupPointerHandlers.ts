import { useCallback } from 'react'
import type React from 'react'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import type { MarkupDrawingSize } from '../capture/useMarkupMode'
import type { PendingText } from './useMarkupKeyboardShortcuts'
import type { MarkupPoint, MarkupTool } from './markup-drawing-model'
import {
  beginDrawGesture,
  beginEraseGesture,
  cancelGesture,
  endGesture,
  moveGesture,
  type MarkupEditorState
} from './markup-gesture'
import type { TextInkBoxMeasurer } from './markup-shape-hit-test'

export function markupPointFromEvent(
  event: { clientX: number; clientY: number },
  rect: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
  capture: MarkupDrawingSize
): MarkupPoint {
  return {
    x: ((event.clientX - rect.left) * capture.cssWidth) / (rect.width || capture.cssWidth),
    y: ((event.clientY - rect.top) * capture.cssHeight) / (rect.height || capture.cssHeight)
  }
}

export type MarkupPointerParams = {
  capture: MarkupDrawingSize
  scaleX: number
  scaleY: number
  busy: boolean
  tool: MarkupTool
  color: string
  width: number
  pendingText: PendingText | null
  canvasRef: React.RefObject<HTMLCanvasElement | null>
  measureTextInkBox: TextInkBoxMeasurer
  setPendingText: (value: PendingText | null) => void
  setState: React.Dispatch<React.SetStateAction<MarkupEditorState>>
}

export function useMarkupPointerHandlers(params: MarkupPointerParams) {
  const {
    capture,
    scaleX,
    scaleY,
    busy,
    tool,
    color,
    width,
    pendingText,
    canvasRef,
    measureTextInkBox,
    setPendingText,
    setState
  } = params

  const pointFromEvent = useCallback(
    (event: { clientX: number; clientY: number }): MarkupPoint => {
      const canvas = canvasRef.current
      if (!canvas) {
        return { x: 0, y: 0 }
      }
      return markupPointFromEvent(event, canvas.getBoundingClientRect(), capture)
    },
    [canvasRef, capture]
  )

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>) => {
      if (busy || event.button !== 0) {
        return
      }
      const point = pointFromEvent(event)
      if (tool === 'text') {
        // With a text input open, this click commits via blur instead of opening another placement.
        if (pendingText) {
          return
        }
        // Why: keep focus off the canvas so the mounting text input keeps it.
        event.preventDefault()
        setPendingText({ x: point.x, y: point.y, initial: '' })
        return
      }
      event.currentTarget.setPointerCapture(event.pointerId)
      const { pointerId } = event
      if (tool === 'eraser') {
        setState((state) => beginEraseGesture(state, pointerId, point, measureTextInkBox))
        return
      }
      const id = createBrowserUuid()
      const shape =
        tool === 'pen' || tool === 'highlight'
          ? { id, kind: tool, color, width, points: [point] }
          : { id, kind: tool, color, width, from: point, to: point }
      setState((state) => beginDrawGesture(state, pointerId, shape))
    },
    [
      busy,
      color,
      measureTextInkBox,
      pendingText,
      pointFromEvent,
      setPendingText,
      setState,
      tool,
      width
    ]
  )

  const onPointerMove = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>) => {
      const point = pointFromEvent(event)
      const { pointerId } = event
      setState((state) =>
        moveGesture(state, pointerId, point, measureTextInkBox, { x: scaleX, y: scaleY })
      )
    },
    [measureTextInkBox, pointFromEvent, scaleX, scaleY, setState]
  )

  const onPointerUp = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>) => {
      const { pointerId } = event
      setState((state) => endGesture(state, pointerId))
    },
    [setState]
  )

  const onPointerCancel = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>) => {
      const { pointerId } = event
      setState((state) => cancelGesture(state, pointerId))
    },
    [setState]
  )

  return { onPointerDown, onPointerMove, onPointerUp, onPointerCancel }
}
