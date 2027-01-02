import type { DistanceMeasurement, PointerActivationConstraint } from '@dnd-kit/core'

export type PointerCoordinates = { x: number; y: number }

export const DEFAULT_POINTER_COORDINATES: PointerCoordinates = { x: 0, y: 0 }
export const TAB_DRAG_EARLY_MOVE_CONFIRMATION_MS = 50
const TAB_DRAG_CONFIRMED_DISTANCE_SAMPLE_COUNT = 2

type ListenerEntry = {
  eventName: string
  handler: EventListener
  options?: AddEventListenerOptions | boolean
  target: EventTarget
}

export class PointerSensorListenerBag {
  private readonly listeners: ListenerEntry[] = []

  add<T extends Event>(
    target: EventTarget | null,
    eventName: string,
    handler: (event: T) => void,
    options?: AddEventListenerOptions | boolean
  ): void {
    if (!target) {
      return
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: DOM listeners receive the event subtype for eventName.
    const listener = handler as EventListener
    target.addEventListener(eventName, listener, options)
    this.listeners.push({ eventName, handler: listener, options, target })
  }

  removeAll = (): void => {
    for (const { eventName, handler, options, target } of this.listeners) {
      target.removeEventListener(eventName, handler, options)
    }
    this.listeners.length = 0
  }
}

export function isDistanceConstraint(
  constraint: PointerActivationConstraint
): constraint is Extract<PointerActivationConstraint, { distance: DistanceMeasurement }> {
  return 'distance' in constraint
}

export function isDelayConstraint(
  constraint: PointerActivationConstraint
): constraint is Extract<PointerActivationConstraint, { delay: number }> {
  return 'delay' in constraint
}

export function getOwnerDocument(target: EventTarget | null): Document {
  if (target instanceof Document) {
    return target
  }
  if (target instanceof Node) {
    return target.ownerDocument ?? document
  }
  return document
}

export function getPointerCoordinates(event: Event): PointerCoordinates | null {
  if (
    'clientX' in event &&
    'clientY' in event &&
    typeof event.clientX === 'number' &&
    typeof event.clientY === 'number'
  ) {
    return { x: event.clientX, y: event.clientY }
  }
  return null
}

export function subtractCoordinates(
  start: PointerCoordinates,
  current: PointerCoordinates
): PointerCoordinates {
  return {
    x: start.x - current.x,
    y: start.y - current.y
  }
}

export function hasExceededDistance(
  delta: PointerCoordinates,
  measurement: DistanceMeasurement
): boolean {
  const dx = Math.abs(delta.x)
  const dy = Math.abs(delta.y)

  if (typeof measurement === 'number') {
    return Math.hypot(dx, dy) > measurement
  }
  if ('x' in measurement && 'y' in measurement) {
    return dx > measurement.x && dy > measurement.y
  }
  if ('x' in measurement) {
    return dx > measurement.x
  }
  if ('y' in measurement) {
    return dy > measurement.y
  }
  return false
}

export function shouldActivateTabDragFromDistanceSample({
  elapsedMs,
  overThresholdSampleCount
}: {
  elapsedMs: number
  overThresholdSampleCount: number
}): boolean {
  // Require another sample or a short grace period because the first post-focus motion can be stale/coalesced.
  return (
    elapsedMs >= TAB_DRAG_EARLY_MOVE_CONFIRMATION_MS ||
    overThresholdSampleCount >= TAB_DRAG_CONFIRMED_DISTANCE_SAMPLE_COUNT
  )
}
