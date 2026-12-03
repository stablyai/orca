import { useRef, useState, type PointerEvent, type RefObject } from 'react'
import type { CanvasMove, CanvasMoveTarget } from './pipeline-canvas-layout'
import type { CanvasPoint } from './pipeline-canvas-routing'

type Connection = { source: string; point?: CanvasPoint; target?: number }
type PointerGesture = {
  pointerId: number
  start: CanvasPoint
  active: boolean
} & GestureAction

type GestureAction = { kind: 'move'; item: CanvasMove } | { kind: 'connect'; source: string }

export function usePipelineCanvasGesture({
  plane,
  scale,
  canTarget,
  move,
  connect
}: {
  plane: RefObject<HTMLDivElement | null>
  scale: number
  canTarget: (source: string, target: number) => boolean
  move?: (item: CanvasMove) => void
  connect?: (source: string, target: number) => void
}) {
  const pointer = useRef<PointerGesture>(null)
  const skipClick = useRef(false)
  const [moving, setMoving] = useState<CanvasMove>()
  const [wire, setWire] = useState<Connection>()

  function pointAt(event: PointerEvent) {
    const rect = plane.current!.getBoundingClientRect()
    return { x: (event.clientX - rect.left) / scale, y: (event.clientY - rect.top) / scale }
  }

  function targetAt(event: PointerEvent) {
    const input = document
      .elementFromPoint(event.clientX, event.clientY)
      ?.closest<HTMLButtonElement>('button[data-canvas-target]')
    return input && plane.current?.contains(input) ? Number(input.dataset.canvasTarget) : undefined
  }

  function begin(event: PointerEvent<HTMLButtonElement>, action: GestureAction) {
    if (event.button !== 0 || !event.isPrimary) {
      return
    }
    skipClick.current = false
    if (action.kind === 'move' && wire) {
      return
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    pointer.current = {
      ...action,
      pointerId: event.pointerId,
      start: pointAt(event),
      active: false
    }
  }

  function cancel() {
    const active = Boolean(wire || moving || pointer.current)
    if (pointer.current) {
      skipClick.current = true
    }
    pointer.current = null
    setWire(undefined)
    setMoving(undefined)
    return active
  }

  function finishConnection(source: string, target: number) {
    setWire(undefined)
    connect?.(source, target)
  }

  function previewConnection(source: string, event: PointerEvent, point: CanvasPoint) {
    const target = targetAt(event)
    setWire({
      source,
      point,
      target: target !== undefined && canTarget(source, target) ? target : undefined
    })
  }

  function movedItem(gesture: Extract<PointerGesture, { kind: 'move' }>, point: CanvasPoint) {
    const { item, start } = gesture
    return {
      target: item.target,
      point: { x: item.point.x + point.x - start.x, y: item.point.y + point.y - start.y }
    }
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const gesture = pointer.current
    if (!gesture || gesture.pointerId !== event.pointerId) {
      if (wire && event.pointerType !== 'touch') {
        previewConnection(wire.source, event, pointAt(event))
      }
      return
    }
    const point = pointAt(event)
    if (
      !gesture.active &&
      Math.hypot(point.x - gesture.start.x, point.y - gesture.start.y) * scale < 4
    ) {
      return
    }
    gesture.active = true
    if (gesture.kind === 'move') {
      setWire(undefined)
      setMoving(movedItem(gesture, point))
    } else {
      previewConnection(gesture.source, event, point)
    }
  }

  function onPointerUp(event: PointerEvent<HTMLDivElement>) {
    const gesture = pointer.current
    if (!gesture || gesture.pointerId !== event.pointerId) {
      return
    }
    pointer.current = null
    if (!gesture.active) {
      return
    }
    skipClick.current = true
    if (gesture.kind === 'move') {
      setMoving(undefined)
      move?.(movedItem(gesture, pointAt(event)))
    } else {
      const target = targetAt(event)
      if (target !== undefined) {
        finishConnection(gesture.source, target)
      } else {
        setWire(undefined)
      }
    }
  }

  return {
    moving,
    wire,
    beginMove(
      event: PointerEvent<HTMLButtonElement>,
      target: CanvasMoveTarget,
      position: { left: number; top: number }
    ) {
      begin(event, { kind: 'move', item: { target, point: { x: position.left, y: position.top } } })
    },
    beginConnection(event: PointerEvent<HTMLButtonElement>, source: string) {
      begin(event, { kind: 'connect', source })
    },
    cancel,
    onPointerMove,
    onPointerUp,
    onPointerLeave() {
      if (wire && !pointer.current) {
        setWire({ source: wire.source })
      }
    },
    onPointerCancel(event: PointerEvent<HTMLDivElement>) {
      if (pointer.current?.pointerId === event.pointerId) {
        cancel()
      }
    },
    consumeDragClick(detail: number) {
      const consumed = detail > 0 && skipClick.current
      skipClick.current = false
      return consumed
    },
    activateOutput(source: string) {
      setWire(wire?.source === source ? undefined : { source })
    },
    focusTarget(target: number) {
      if (wire) {
        setWire({
          source: wire.source,
          target: canTarget(wire.source, target) ? target : undefined
        })
      }
    },
    activateTarget(target: number) {
      if (wire) {
        finishConnection(wire.source, target)
      }
    }
  }
}
