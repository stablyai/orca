// @vitest-environment happy-dom

import type { DroppableContainer, SensorProps, UniqueIdentifier } from '@dnd-kit/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installTabDragMissedEndListeners } from './tab-drag-missed-end-listeners'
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

function createSensorProps(target: EventTarget): {
  props: SensorProps<TabDragPointerSensorOptions>
  onStart: ReturnType<typeof vi.fn>
  onEnd: ReturnType<typeof vi.fn>
  onCancel: ReturnType<typeof vi.fn>
  onAbort: ReturnType<typeof vi.fn>
} {
  const onStart = vi.fn()
  const onEnd = vi.fn()
  const onCancel = vi.fn()
  const onAbort = vi.fn()
  const event = new PointerEvent('pointerdown', { clientX: 10, clientY: 10, isPrimary: true })
  Object.defineProperty(event, 'target', { value: target })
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
    options: {},
    onStart,
    onPending: vi.fn(),
    onMove: vi.fn(),
    onEnd,
    onCancel,
    onAbort
  }
  return { props, onStart, onEnd, onCancel, onAbort }
}

describe('TabDragPointerSensor and installTabDragMissedEndListeners guest focus guards', () => {
  let webview: HTMLElement
  let button: HTMLButtonElement
  let releaseMissedEnd: (() => void) | null = null

  beforeEach(() => {
    vi.useFakeTimers()
    webview = document.createElement('webview')
    webview.tabIndex = 0
    button = document.createElement('button')
    document.body.append(webview, button)
  })

  afterEach(() => {
    releaseMissedEnd?.()
    releaseMissedEnd = null
    webview.remove()
    button.remove()
    vi.useRealTimers()
  })

  it('forgives the single guest-to-embedder focus handoff when a drag starts with a webview focused', () => {
    webview.focus()
    expect(document.activeElement?.tagName).toBe('WEBVIEW')

    const { props, onStart, onEnd, onCancel } = createSensorProps(button)
    const onMissedEnd = vi.fn()
    new TabDragPointerSensor(props)
    releaseMissedEnd = installTabDragMissedEndListeners(onMissedEnd)
    expect(onStart).toHaveBeenCalledTimes(1)

    window.dispatchEvent(new FocusEvent('focus'))
    vi.runAllTimers()
    expect(onCancel).not.toHaveBeenCalled()
    expect(onMissedEnd).not.toHaveBeenCalled()

    document.dispatchEvent(new PointerEvent('pointerup', { clientX: 40, clientY: 10 }))
    expect(onEnd).toHaveBeenCalledTimes(1)
    expect(onCancel).not.toHaveBeenCalled()
  })

  it('recovers from a mid-drag webview blur by blurring the guest and forgiving the paired focus', () => {
    button.focus()
    const { props, onEnd, onCancel } = createSensorProps(button)
    const onMissedEnd = vi.fn()
    new TabDragPointerSensor(props)
    releaseMissedEnd = installTabDragMissedEndListeners(onMissedEnd)

    webview.focus()
    expect(document.activeElement).toBe(webview)

    window.dispatchEvent(new FocusEvent('blur'))
    expect(document.activeElement).not.toBe(webview)
    window.dispatchEvent(new FocusEvent('focus'))
    vi.runAllTimers()

    expect(onCancel).not.toHaveBeenCalled()
    expect(onMissedEnd).not.toHaveBeenCalled()

    document.dispatchEvent(new PointerEvent('pointerup', { clientX: 60, clientY: 10 }))
    expect(onEnd).toHaveBeenCalledTimes(1)
  })

  it('cancels on a real window blur after a prior guest bounce and on a second unexpected focus', () => {
    // 1. Real window blur after a prior guest-focus bounce cancels both sensor and missed-end.
    button.focus()
    const first = createSensorProps(button)
    const onMissedEnd1 = vi.fn()
    new TabDragPointerSensor(first.props)
    releaseMissedEnd = installTabDragMissedEndListeners(onMissedEnd1)

    webview.focus()
    window.dispatchEvent(new FocusEvent('blur'))
    window.dispatchEvent(new FocusEvent('focus'))
    vi.runAllTimers()
    expect(first.onCancel).not.toHaveBeenCalled()
    expect(onMissedEnd1).not.toHaveBeenCalled()

    // Real app switch blur (activeElement is no longer WEBVIEW).
    window.dispatchEvent(new FocusEvent('blur'))
    vi.runAllTimers()
    expect(first.onCancel).toHaveBeenCalledTimes(1)
    expect(onMissedEnd1).toHaveBeenCalledTimes(1)
    releaseMissedEnd()
    releaseMissedEnd = null

    // 2. Second unexpected window focus after the initial guest handoff cancels both.
    webview.focus()
    const second = createSensorProps(button)
    const onMissedEnd2 = vi.fn()
    new TabDragPointerSensor(second.props)
    releaseMissedEnd = installTabDragMissedEndListeners(onMissedEnd2)

    window.dispatchEvent(new FocusEvent('focus'))
    vi.runAllTimers()
    expect(second.onCancel).not.toHaveBeenCalled()
    expect(onMissedEnd2).not.toHaveBeenCalled()

    window.dispatchEvent(new FocusEvent('focus'))
    vi.runAllTimers()
    expect(second.onCancel).toHaveBeenCalledTimes(1)
    expect(onMissedEnd2).toHaveBeenCalledTimes(1)
  })
})

describe('TabDragPointerSensor button state', () => {
  function pressTab() {
    const sensor = createSensorProps(document.body)
    Object.defineProperty(sensor.props.event, 'timeStamp', { value: 0 })
    sensor.props.options = { activationConstraint: { distance: 12 } }
    new TabDragPointerSensor(sensor.props)
    return sensor
  }

  function moveTo(clientX: number, timeStamp: number, buttons: number): void {
    const event = new PointerEvent('pointermove', { clientX, clientY: 10, buttons })
    Object.defineProperty(event, 'timeStamp', { value: timeStamp })
    document.dispatchEvent(event)
  }

  it('never starts a drag from a press whose release was missed', () => {
    const { onStart, onEnd, onCancel, onAbort } = pressTab()
    moveTo(60, 20, 0)
    moveTo(70, 30, 0)
    expect(onCancel).not.toHaveBeenCalled()

    moveTo(80, 60, 0)
    moveTo(90, 70, 1)
    document.dispatchEvent(new PointerEvent('pointerup', { clientX: 90, clientY: 10 }))

    expect(onStart).not.toHaveBeenCalled()
    expect(onEnd).not.toHaveBeenCalled()
    expect(onAbort).toHaveBeenCalledTimes(1)
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('still drops a drag whose last move reports no button', () => {
    const { onStart, onEnd, onCancel } = pressTab()
    moveTo(60, 60, 1)
    expect(onStart).toHaveBeenCalledTimes(1)

    moveTo(70, 70, 0)
    document.dispatchEvent(new PointerEvent('pointerup', { clientX: 70, clientY: 10 }))

    expect(onEnd).toHaveBeenCalledTimes(1)
    expect(onCancel).not.toHaveBeenCalled()
  })
})
