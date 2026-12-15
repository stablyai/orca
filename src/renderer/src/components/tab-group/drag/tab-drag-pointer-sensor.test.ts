// @vitest-environment happy-dom
import type { SensorProps } from '@dnd-kit/core'
import { afterEach, expect, it, vi } from 'vitest'
import { TabDragPointerSensor, type TabDragPointerSensorOptions } from './tab-drag-pointer-sensor'

afterEach(() => {
  vi.restoreAllMocks()
})

function pressTab() {
  const callbacks = {
    onStart: vi.fn(),
    onMove: vi.fn(),
    onEnd: vi.fn(),
    onCancel: vi.fn(),
    onAbort: vi.fn(),
    onPending: vi.fn()
  }
  const event = new PointerEvent('pointerdown', { clientX: 100, clientY: 20, buttons: 1 })
  vi.spyOn(performance, 'now').mockReturnValue(0)
  new TabDragPointerSensor({
    ...callbacks,
    active: 'tab-1',
    event,
    activeNode: { current: null },
    context: { current: {} },
    options: { activationConstraint: { distance: 12 } }
  } as unknown as SensorProps<TabDragPointerSensorOptions>)
  return callbacks
}

function moveAfterPress(buttons: number) {
  vi.spyOn(performance, 'now').mockReturnValue(60)
  document.dispatchEvent(new PointerEvent('pointermove', { clientX: 100, clientY: 60, buttons }))
}

it('cancels instead of dragging when the release never reached the page', () => {
  const callbacks = pressTab()
  moveAfterPress(0)

  expect(callbacks.onStart).not.toHaveBeenCalled()
  expect(callbacks.onAbort).toHaveBeenCalledWith('tab-1')
  expect(callbacks.onCancel).toHaveBeenCalled()
})

it('starts the drag when the button is still held', () => {
  const callbacks = pressTab()
  moveAfterPress(1)

  expect(callbacks.onStart).toHaveBeenCalled()
  expect(callbacks.onCancel).not.toHaveBeenCalled()
})
