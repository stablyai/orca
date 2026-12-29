// @vitest-environment happy-dom

import type { DroppableContainer, SensorProps, UniqueIdentifier } from '@dnd-kit/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDragPointer, recordTabDragPointer } from './tab-drag-pointer'
import { TabDragPointerSensor, type TabDragPointerSensorOptions } from './tab-drag-pointer-sensor'
import { getTabDragActivationDistance } from './useTabDragSplit'

class EmptyDroppableContainers extends Map<UniqueIdentifier, DroppableContainer> {
  override get(id: UniqueIdentifier | null | undefined): DroppableContainer | undefined {
    return id == null ? undefined : super.get(id)
  }

  toArray(): DroppableContainer[] {
    return []
  }

  getEnabled(): DroppableContainer[] {
    return []
  }

  getNodeFor(): HTMLElement | undefined {
    return undefined
  }
}

function createSensor(
  target: EventTarget,
  options: TabDragPointerSensorOptions = {
    activationConstraint: { distance: getTabDragActivationDistance(true) }
  }
) {
  const onStart = vi.fn()
  const onMove = vi.fn()
  const onEnd = vi.fn()
  const onCancel = vi.fn()
  const onAbort = vi.fn()
  const event = new PointerEvent('pointerdown', {
    clientX: 100,
    clientY: 20,
    button: 0,
    buttons: 1,
    isPrimary: true,
    bubbles: true
  })
  Object.defineProperty(event, 'target', { value: target })
  Object.defineProperty(event, 'timeStamp', { value: 0 })

  const props: SensorProps<TabDragPointerSensorOptions> = {
    active: 'tab-1',
    activeNode: {
      id: 'tab-1',
      key: 'tab-1',
      node: { current: null },
      activatorNode: { current: null },
      data: { current: undefined }
    },
    event,
    context: {
      current: {
        activatorEvent: event,
        active: null,
        activeNode: null,
        collisionRect: null,
        collisions: null,
        draggableNodes: new Map(),
        draggingNode: null,
        draggingNodeRect: null,
        droppableRects: new Map(),
        droppableContainers: new EmptyDroppableContainers(),
        over: null,
        scrollableAncestors: [],
        scrollAdjustedTranslate: null
      }
    },
    options,
    onStart,
    onPending: vi.fn(),
    onMove,
    onEnd,
    onCancel,
    onAbort
  }

  new TabDragPointerSensor(props)
  return { props, onStart, onMove, onEnd, onCancel, onAbort }
}

function dispatchMove(clientX: number, clientY: number, timeStamp: number, buttons: number): void {
  const event = new PointerEvent('pointermove', {
    clientX,
    clientY,
    buttons,
    isPrimary: true,
    bubbles: true
  })
  Object.defineProperty(event, 'timeStamp', { value: timeStamp })
  document.dispatchEvent(event)
}

function dispatchUp(target: EventTarget, clientX: number, clientY: number, timeStamp = 100): void {
  const event = new PointerEvent('pointerup', {
    clientX,
    clientY,
    button: 0,
    buttons: 0,
    isPrimary: true,
    bubbles: true
  })
  Object.defineProperty(event, 'timeStamp', { value: timeStamp })
  target.dispatchEvent(event)
}

describe('TabDragPointerSensor', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    recordTabDragPointer(null)
  })

  afterEach(() => {
    vi.runAllTimers()
    vi.useRealTimers()
    recordTabDragPointer(null)
    document.body.innerHTML = ''
  })

  it('ignores click drift up to 16px and starts a drag on intentional 24px movement', () => {
    const jitter = createSensor(document.body)
    dispatchMove(114, 24, 16, 1)
    dispatchMove(116, 20, 32, 1)
    dispatchUp(document, 116, 20, 40)

    expect(jitter.onStart).not.toHaveBeenCalled()
    expect(jitter.onAbort).toHaveBeenCalledTimes(1)
    expect(jitter.onEnd).toHaveBeenCalledTimes(1)

    const intentional = createSensor(document.body)
    dispatchMove(124, 20, 16, 1)
    dispatchMove(128, 20, 32, 1)
    dispatchUp(document, 128, 20, 48)

    expect(intentional.onStart).toHaveBeenCalledTimes(1)
    expect(intentional.onEnd).toHaveBeenCalledTimes(1)
    expect(intentional.onCancel).not.toHaveBeenCalled()
  })

  it('cancels an active drag whose release was missed after the lost-release wait expires', () => {
    const onPointerMove = vi.fn()
    const { onStart, onMove, onEnd, onCancel } = createSensor(document.body, {
      activationConstraint: { distance: getTabDragActivationDistance(true) },
      onPointerMove
    })
    dispatchMove(130, 20, 60, 1)
    expect(onStart).toHaveBeenCalledTimes(1)

    // Buttonless moves still update coordinates during the wait window, then cancel if no pointerup arrives.
    dispatchMove(160, 80, 90, 0)
    dispatchMove(180, 120, 110, 0)
    expect(onPointerMove).toHaveBeenCalledTimes(2)
    expect(onMove).toHaveBeenNthCalledWith(1, { x: 160, y: 80 })
    expect(onMove).toHaveBeenNthCalledWith(2, { x: 180, y: 120 })

    vi.advanceTimersByTime(100)
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onEnd).not.toHaveBeenCalled()

    // Once cancelled, further moves are ignored.
    dispatchMove(200, 140, 220, 0)
    expect(onMove).toHaveBeenCalledTimes(2)
  })

  it('cancels an orphaned drag on a new primary press before its pointerup can commit a drop', () => {
    const { onStart, onEnd, onCancel } = createSensor(document.body)
    dispatchMove(130, 20, 60, 1)
    expect(onStart).toHaveBeenCalledTimes(1)

    const nextTarget = document.createElement('button')
    document.body.append(nextTarget)
    const clicked = vi.fn()
    nextTarget.addEventListener('click', clicked)

    nextTarget.dispatchEvent(
      new PointerEvent('pointerdown', {
        clientX: 200,
        clientY: 100,
        button: 0,
        buttons: 1,
        isPrimary: true,
        bubbles: true
      })
    )
    expect(onCancel).toHaveBeenCalledTimes(1)

    dispatchUp(nextTarget, 200, 100, 120)
    nextTarget.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(onEnd).not.toHaveBeenCalled()
    expect(clicked).toHaveBeenCalledTimes(1)
  })

  it('forwards moves and still drops cleanly when macOS sends a buttonless move right before pointerup', () => {
    const onPointerMove = vi.fn()
    const { props, onStart, onMove, onEnd, onCancel } = createSensor(document.body, {
      activationConstraint: { distance: getTabDragActivationDistance(true) },
      onPointerMove
    })
    dispatchMove(130, 20, 60, 1)
    expect(onStart).toHaveBeenCalledTimes(1)

    dispatchMove(165, 95, 75, 0)
    expect(onPointerMove).toHaveBeenCalledTimes(1)
    expect(onPointerMove).toHaveBeenCalledWith(
      expect.objectContaining({ clientX: 165, clientY: 95, buttons: 0 }),
      undefined,
      { x: 100, y: 20 }
    )
    expect(onMove).toHaveBeenCalledTimes(1)
    expect(onMove).toHaveBeenCalledWith({ x: 165, y: 95 })

    vi.advanceTimersByTime(20)
    dispatchUp(document, 170, 100, 95)

    expect(onEnd).toHaveBeenCalledTimes(1)
    expect(onCancel).not.toHaveBeenCalled()
    expect(
      getDragPointer({
        activatorEvent: props.event,
        delta: { x: 0, y: 0 },
        active: {
          id: 'tab-1',
          data: { current: undefined },
          rect: { current: { initial: null, translated: null } }
        }
      })
    ).toEqual({ x: 170, y: 100 })
  })

  it('resumes an active drag if buttons return before the lost-release wait expires', () => {
    const { onStart, onMove, onEnd, onCancel } = createSensor(document.body)
    dispatchMove(130, 20, 60, 1)
    expect(onStart).toHaveBeenCalledTimes(1)

    dispatchMove(150, 20, 75, 0)
    vi.advanceTimersByTime(50)
    dispatchMove(165, 25, 125, 1)
    vi.advanceTimersByTime(100)

    expect(onCancel).not.toHaveBeenCalled()
    expect(onMove).toHaveBeenCalledWith({ x: 165, y: 25 })

    dispatchUp(document, 165, 25, 225)
    expect(onEnd).toHaveBeenCalledTimes(1)
  })

  it('still ends a drag when a child element stops propagation on pointerup', () => {
    const child = document.createElement('div')
    document.body.append(child)
    child.addEventListener('pointerup', (event) => event.stopPropagation())

    const { onStart, onEnd, onCancel } = createSensor(document.body)
    dispatchMove(130, 20, 60, 1)
    expect(onStart).toHaveBeenCalledTimes(1)

    dispatchUp(child, 150, 40, 90)
    expect(onEnd).toHaveBeenCalledTimes(1)
    expect(onCancel).not.toHaveBeenCalled()
  })

  it('cancels an active drag on document visibilitychange', () => {
    const { onStart, onEnd, onCancel } = createSensor(document.body)
    dispatchMove(130, 20, 60, 1)
    expect(onStart).toHaveBeenCalledTimes(1)

    document.dispatchEvent(new Event('visibilitychange'))
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onEnd).not.toHaveBeenCalled()
  })
})
