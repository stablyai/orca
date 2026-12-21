import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useKeyboardButtonPresses } from './use-keyboard-button-presses'

let presses: ReturnType<typeof useKeyboardButtonPresses>
let tree: ReactTestRenderer | null = null
function Harness() {
  presses = useKeyboardButtonPresses()
  return null
}
beforeEach(() => {
  vi.useFakeTimers()
  act(() => {
    tree = create(createElement(Harness))
  })
})
afterEach(() => {
  act(() => tree?.unmount())
  tree = null
  vi.useRealTimers()
})

it('schedules nothing when a release has no keyboard press, as for a touch', () => {
  presses.release('arrowUp')
  expect(vi.getTimerCount()).toBe(0)
  expect(presses.isActive('arrowUp')).toBe(false)
})

it('keeps a released press until the click right after it, then ends it', () => {
  presses.start('arrowUp')
  presses.release('arrowUp')
  expect(presses.isActive('arrowUp')).toBe(true)
  vi.runAllTimers()
  expect(presses.isActive('arrowUp')).toBe(false)
})

it("never lets an earlier press's release end a newer press of the same key", () => {
  presses.start('backspace')
  presses.release('backspace')
  presses.start('backspace')
  vi.runAllTimers()
  expect(presses.isActive('backspace')).toBe(true)
})

it('clears pending releases on unmount', () => {
  presses.start('arrowDown')
  presses.release('arrowDown')
  expect(vi.getTimerCount()).toBe(1)
  act(() => tree?.unmount())
  tree = null
  expect(vi.getTimerCount()).toBe(0)
})
