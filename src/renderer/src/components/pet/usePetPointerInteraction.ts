import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { nextPetDragAnimation, type PetDragAnimation } from './pet-animation'

type Point = { x: number; y: number }

// A click's sub-threshold jitter must not commit a move, or it would replace an off-screen drop point.
const PET_DRAG_THRESHOLD_PX = 4

export type PetPointerInteraction = {
  dragging: boolean
  dragAnimation: PetDragAnimation
  hovering: boolean
  // Grab generation restarts sprite playback at frame 0.
  dragGeneration: number
  handlers: {
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void
    onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void
    onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void
    onPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) => void
    onLostPointerCapture: (event: ReactPointerEvent<HTMLDivElement>) => void
    onPointerEnter: () => void
    onPointerLeave: () => void
  }
}

const clientPoint = (event: ReactPointerEvent): Point => ({ x: event.clientX, y: event.clientY })
/** For a pet that is its own window: the window follows the pointer, so client points stand still. */
export const screenPoint = (event: ReactPointerEvent): Point => ({
  x: event.screenX,
  y: event.screenY
})

// moveTo receives the desired unclamped overlay position.
export function usePetPointerInteraction(
  position: Point,
  moveTo: (next: Point) => void,
  pointOf: (event: ReactPointerEvent) => Point = clientPoint,
  onClick?: () => void
): PetPointerInteraction {
  const [dragging, setDragging] = useState(false)
  const [dragAnimation, setDragAnimation] = useState<PetDragAnimation>(null)
  const [hovering, setHovering] = useState(false)
  const [dragGeneration, setDragGeneration] = useState(0)
  const dragOffsetRef = useRef<Point>({ x: 0, y: 0 })
  const dragStartRef = useRef<Point>({ x: 0, y: 0 })
  const dragMovedRef = useRef(false)
  // Advance horizontal hysteresis only on accepted direction changes; keep it separate from position anchors.
  const dragBaselineXRef = useRef(0)
  // Read/write refs in handlers so batched moves cannot resurrect a stale direction.
  const dragDirectionRef = useRef<PetDragAnimation>(null)
  const activePointerRef = useRef<number | null>(null)

  // Capture pointer events beyond the window so outside releases cannot leave dragging stuck.
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    // Accept one primary-button pointer so additional touches cannot replace active anchors.
    if (event.button !== 0 || activePointerRef.current !== null) {
      return
    }
    activePointerRef.current = event.pointerId
    const point = pointOf(event)
    dragOffsetRef.current = {
      x: point.x - position.x,
      y: point.y - position.y
    }
    dragStartRef.current = point
    dragMovedRef.current = false
    dragBaselineXRef.current = point.x
    dragDirectionRef.current = null
    event.currentTarget.setPointerCapture(event.pointerId)
    setDragging(true)
    setDragAnimation(null)
    setDragGeneration((generation) => generation + 1)
    event.preventDefault()
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.pointerId !== activePointerRef.current) {
      return
    }
    const point = pointOf(event)
    const next = nextPetDragAnimation(dragDirectionRef.current, point.x - dragBaselineXRef.current)
    if (next.accepted) {
      dragBaselineXRef.current = point.x
      if (next.animation !== dragDirectionRef.current) {
        dragDirectionRef.current = next.animation
        setDragAnimation(next.animation)
      }
    }
    if (!dragMovedRef.current) {
      const distance = Math.hypot(
        point.x - dragStartRef.current.x,
        point.y - dragStartRef.current.y
      )
      if (distance < PET_DRAG_THRESHOLD_PX) {
        return
      }
      dragMovedRef.current = true
    }
    moveTo({
      x: point.x - dragOffsetRef.current.x,
      y: point.y - dragOffsetRef.current.y
    })
  }

  const finishDrag = (event: ReactPointerEvent<HTMLDivElement>, commitClick: boolean): void => {
    if (event.pointerId !== activePointerRef.current) {
      return
    }
    const wasClick = commitClick && !dragMovedRef.current
    activePointerRef.current = null
    dragDirectionRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    setDragging(false)
    setDragAnimation(null)
    if (wasClick) {
      onClick?.()
    }
  }

  return {
    dragging,
    dragAnimation,
    hovering,
    dragGeneration,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: (event) => finishDrag(event, true),
      onPointerCancel: (event) => finishDrag(event, false),
      // Capture may be revoked without pointerup; end the drag then too.
      onLostPointerCapture: (event) => finishDrag(event, false),
      onPointerEnter: () => setHovering(true),
      onPointerLeave: () => setHovering(false)
    }
  }
}
