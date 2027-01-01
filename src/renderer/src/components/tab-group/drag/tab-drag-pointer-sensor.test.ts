// @vitest-environment happy-dom

import type { SensorProps } from '@dnd-kit/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TabDragPointerSensor, type TabDragPointerSensorOptions } from './tab-drag-pointer-sensor'

const MOUSE = { pointerId: 1, pointerType: 'mouse' }
const TOUCH = { pointerId: 2, pointerType: 'touch' }
const PEN = { pointerId: 3, pointerType: 'pen' }

function dispatchPointer(type: string, clientX: number, buttons: number, pointer = MOUSE): Event {
  const event = new PointerEvent(type, {
    ...pointer,
    clientX,
    clientY: 20,
    buttons,
    isPrimary: true
  })
  document.dispatchEvent(event)
  return event
}

function startDrag() {
  const event = dispatchPointer('pointerdown', 100, 1)
  const ref = { current: null }
  const props: SensorProps<TabDragPointerSensorOptions> = {
    active: 'tab-1',
    activeNode: {
      id: 'tab-1',
      key: 'tab-1',
      node: ref,
      activatorNode: ref,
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
        droppableContainers: Object.assign(new Map(), {
          toArray: () => [],
          getEnabled: () => [],
          getNodeFor: () => undefined
        }),
        over: null,
        scrollableAncestors: [],
        scrollAdjustedTranslate: null
      }
    },
    options: { activationConstraint: { distance: 12 } },
    onStart: vi.fn(),
    onPending: vi.fn(),
    onMove: vi.fn(),
    onEnd: vi.fn(),
    onCancel: vi.fn(),
    onAbort: vi.fn()
  }
  new TabDragPointerSensor(props)
  dispatchPointer('pointermove', 125, 1)
  dispatchPointer('pointermove', 130, 1)
  expect(props.onStart).toHaveBeenCalledTimes(1)
  return props
}

// A drag that outlives its release moves the tab into a split on the next click.
describe('TabDragPointerSensor lost release', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.runAllTimers()
    vi.useRealTimers()
  })

  it('cancels when no release follows a buttonless move', () => {
    const { onEnd, onCancel } = startDrag()
    dispatchPointer('pointermove', 160, 0)
    vi.advanceTimersByTime(100)
    dispatchPointer('pointerup', 180, 0)
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onEnd).not.toHaveBeenCalled()
  })

  it('cancels on the next press instead of dropping on its release', () => {
    const { onEnd, onCancel } = startDrag()
    dispatchPointer('pointerdown', 200, 1)
    dispatchPointer('pointerup', 200, 0)
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onEnd).not.toHaveBeenCalled()
  })

  it('drops at the last position when the release follows a buttonless move', () => {
    const { onMove, onEnd, onCancel } = startDrag()
    dispatchPointer('pointermove', 165, 0)
    dispatchPointer('pointerup', 165, 0)
    expect(onMove).toHaveBeenLastCalledWith({ x: 165, y: 20 })
    expect(onEnd).toHaveBeenCalledTimes(1)
    expect(onCancel).not.toHaveBeenCalled()
  })

  it('ignores a touch while the mouse holds the tab', () => {
    const { onMove, onEnd, onCancel } = startDrag()
    dispatchPointer('pointerdown', 400, 1, TOUCH)
    dispatchPointer('pointermove', 420, 1, TOUCH)
    dispatchPointer('pointerup', 420, 0, TOUCH)
    expect(onMove).not.toHaveBeenCalled()
    expect(onCancel).not.toHaveBeenCalled()
    expect(onEnd).not.toHaveBeenCalled()

    dispatchPointer('pointerup', 130, 0)
    expect(onEnd).toHaveBeenCalledTimes(1)
  })

  it('follows a held mouse whose motion WSLg reports as a pen', () => {
    const { onMove, onEnd, onCancel } = startDrag()
    dispatchPointer('pointermove', 160, 1, PEN)
    expect(onMove).toHaveBeenLastCalledWith({ x: 160, y: 20 })
    dispatchPointer('pointerup', 160, 0)
    expect(onEnd).toHaveBeenCalledTimes(1)
    expect(onCancel).not.toHaveBeenCalled()
  })
})
