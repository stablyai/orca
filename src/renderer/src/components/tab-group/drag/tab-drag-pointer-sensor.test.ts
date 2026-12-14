// @vitest-environment happy-dom
import type { SensorProps } from '@dnd-kit/core'
import { expect, it, vi } from 'vitest'
import { TabDragPointerSensor, type TabDragPointerSensorOptions } from './tab-drag-pointer-sensor'

function startPendingTabPress() {
  const handlers = {
    onStart: vi.fn(),
    onMove: vi.fn(),
    onEnd: vi.fn(),
    onCancel: vi.fn(),
    onAbort: vi.fn(),
    onPending: vi.fn()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sensor reads only these fields; context.current is destructured on pointerup and no onHoldEnd is set.
  const props = {
    ...handlers,
    active: 'tab-1',
    activeNode: null,
    event: new PointerEvent('pointerdown', { clientX: 0, clientY: 0, button: 0, isPrimary: true }),
    options: { activationConstraint: { distance: 12 } },
    context: { current: { active: null, collisions: null, over: null } }
  } as unknown as SensorProps<TabDragPointerSensorOptions>
  new TabDragPointerSensor(props)
  // Two consecutive over-threshold samples confirm activation without waiting for the grace period.
  const dragPast = (): void => {
    document.dispatchEvent(new PointerEvent('pointermove', { clientX: 20, clientY: 0 }))
    document.dispatchEvent(new PointerEvent('pointermove', { clientX: 24, clientY: 0 }))
  }
  return { handlers, dragPast }
}

it('keeps a pending tab press alive when the press hands focus back from a guest page', () => {
  const { handlers, dragPast } = startPendingTabPress()

  window.dispatchEvent(new Event('focus'))
  dragPast()
  document.dispatchEvent(new PointerEvent('pointerup', { clientX: 24, clientY: 0 }))

  expect(handlers.onStart).toHaveBeenCalledTimes(1)
  expect(handlers.onEnd).toHaveBeenCalledTimes(1)
  expect(handlers.onCancel).not.toHaveBeenCalled()
})

it('cancels a pending tab press when the window loses focus', () => {
  const { handlers, dragPast } = startPendingTabPress()

  window.dispatchEvent(new Event('blur'))
  dragPast()

  expect(handlers.onCancel).toHaveBeenCalledTimes(1)
  expect(handlers.onStart).not.toHaveBeenCalled()
})
