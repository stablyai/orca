// @vitest-environment happy-dom

import type { DroppableContainer, SensorProps, UniqueIdentifier } from '@dnd-kit/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TabDragPointerSensor, type TabDragPointerSensorOptions } from './tab-drag-pointer-sensor'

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

function pointer(type: string, clientX: number, buttons: number, timeStamp: number): PointerEvent {
  const event = new PointerEvent(type, {
    clientX,
    clientY: 20,
    buttons,
    isPrimary: true,
    bubbles: true
  })
  Object.defineProperty(event, 'timeStamp', { value: timeStamp })
  return event
}

function startDrag() {
  const event = pointer('pointerdown', 100, 1, 0)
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
    options: { activationConstraint: { distance: 12 } },
    onStart: vi.fn(),
    onPending: vi.fn(),
    onMove: vi.fn(),
    onEnd: vi.fn(),
    onCancel: vi.fn(),
    onAbort: vi.fn()
  }

  new TabDragPointerSensor(props)
  document.dispatchEvent(pointer('pointermove', 130, 1, 60))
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
    document.body.innerHTML = ''
  })

  it('cancels the drag when no release follows a buttonless move', () => {
    const { onEnd, onCancel } = startDrag()
    document.dispatchEvent(pointer('pointermove', 160, 0, 90))
    vi.advanceTimersByTime(60)
    document.dispatchEvent(pointer('pointermove', 180, 0, 150))
    vi.advanceTimersByTime(40)
    expect(onCancel).toHaveBeenCalledTimes(1)

    document.dispatchEvent(pointer('pointerup', 180, 0, 300))
    expect(onEnd).not.toHaveBeenCalled()
  })

  it('cancels the drag on the next press and lets that click through', () => {
    const { onEnd, onCancel } = startDrag()
    const button = document.createElement('button')
    const clicked = vi.fn()
    button.addEventListener('click', clicked)
    document.body.append(button)

    button.dispatchEvent(pointer('pointerdown', 200, 1, 100))
    button.dispatchEvent(pointer('pointerup', 200, 0, 105))
    button.click()

    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onEnd).not.toHaveBeenCalled()
    expect(clicked).toHaveBeenCalledTimes(1)
  })

  it('still drops when the release follows a buttonless move', () => {
    const { onMove, onEnd, onCancel } = startDrag()
    document.dispatchEvent(pointer('pointermove', 165, 0, 75))
    vi.advanceTimersByTime(20)
    document.dispatchEvent(pointer('pointerup', 165, 0, 95))
    vi.advanceTimersByTime(200)

    expect(onMove).toHaveBeenCalledWith({ x: 165, y: 20 })
    expect(onEnd).toHaveBeenCalledTimes(1)
    expect(onCancel).not.toHaveBeenCalled()
  })
})
