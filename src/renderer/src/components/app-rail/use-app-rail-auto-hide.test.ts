// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  EDGE_PROXIMITY_PX,
  PEEK_HIDE_DELAY_MS,
  PEEK_OPEN_DELAY_MS,
  useAppRailAutoHide
} from './use-app-rail-auto-hide'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function movePointer(clientX: number, clientY = 0, buttons = 0): void {
  act(() => {
    window.dispatchEvent(new PointerEvent('pointermove', { clientX, clientY, buttons }))
  })
}

function setup(compactAutoHide = true) {
  const railRef = { current: document.createElement('nav') }
  const { result } = renderHook(() => useAppRailAutoHide(true, railRef, compactAutoHide))
  return result
}

it('opens after the hover-intent delay once the pointer reaches the passive edge zone', () => {
  const result = setup()
  movePointer(EDGE_PROXIMITY_PX)
  act(() => {
    vi.advanceTimersByTime(PEEK_OPEN_DELAY_MS - 1)
  })
  expect(result.current.peeking).toBe(false)
  act(() => {
    vi.advanceTimersByTime(1)
  })
  expect(result.current.peeking).toBe(true)
})

it('ignores a drag crossing the edge zone', () => {
  const result = setup()
  movePointer(5, 0, 1)
  act(() => {
    vi.advanceTimersByTime(PEEK_OPEN_DELAY_MS + PEEK_HIDE_DELAY_MS)
  })
  expect(result.current.peeking).toBe(false)
})

it('cancels the open when the pointer leaves the zone before the delay elapses', () => {
  const result = setup()
  movePointer(10)
  movePointer(EDGE_PROXIMITY_PX + 1)
  act(() => {
    vi.advanceTimersByTime(PEEK_OPEN_DELAY_MS + PEEK_HIDE_DELAY_MS)
  })
  expect(result.current.peeking).toBe(false)
})

it('holds the rail open along the full-height edge runway while peeking', () => {
  const result = setup()
  movePointer(10)
  act(() => {
    vi.advanceTimersByTime(PEEK_OPEN_DELAY_MS)
  })
  expect(result.current.peeking).toBe(true)
  // The auto-scheduled hide (pointer never entered the rail) must not fire while the pointer stays in the zone.
  act(() => {
    vi.advanceTimersByTime(PEEK_HIDE_DELAY_MS - 1)
  })
  movePointer(EDGE_PROXIMITY_PX)
  act(() => {
    vi.advanceTimersByTime(PEEK_HIDE_DELAY_MS * 2)
  })
  expect(result.current.peeking).toBe(true)
})

it('holds the pill while the cursor rests in the passive zone, then hides after it moves away', () => {
  const result = setup()
  movePointer(14)
  act(() => {
    vi.advanceTimersByTime(PEEK_OPEN_DELAY_MS)
  })
  expect(result.current.peeking).toBe(true)
  // The cursor rests inside the zone without moving: the scheduled hide must not fire under it.
  act(() => {
    vi.advanceTimersByTime(PEEK_HIDE_DELAY_MS * 2)
  })
  expect(result.current.peeking).toBe(true)
  // Leaving the zone without touching the nav or the lip starts the hide.
  movePointer(300)
  act(() => {
    vi.advanceTimersByTime(PEEK_HIDE_DELAY_MS)
  })
  expect(result.current.peeking).toBe(false)
})

it('hides after a runway glide ends with the pointer moving away, never sticking open', () => {
  const result = setup()
  movePointer(14, 0)
  act(() => {
    vi.advanceTimersByTime(PEEK_OPEN_DELAY_MS)
  })
  expect(result.current.peeking).toBe(true)
  movePointer(14, 100)
  movePointer(14, 200)
  movePointer(300, 200)
  act(() => {
    vi.advanceTimersByTime(PEEK_HIDE_DELAY_MS)
  })
  expect(result.current.peeking).toBe(false)
})

it('hides on the normal grace when compact mode is turned off while the pointer rests in the edge zone', () => {
  const railRef = { current: document.createElement('nav') }
  const { result, rerender } = renderHook(
    ({ compact }: { compact: boolean }) => useAppRailAutoHide(true, railRef, compact),
    { initialProps: { compact: true } }
  )
  movePointer(14)
  act(() => {
    vi.advanceTimersByTime(PEEK_OPEN_DELAY_MS)
  })
  expect(result.current.peeking).toBe(true)
  // Toggling compact off drops the zone hold; the pill must hide on the grace, not stick open until the next event.
  rerender({ compact: false })
  act(() => {
    vi.advanceTimersByTime(PEEK_HIDE_DELAY_MS)
  })
  expect(result.current.peeking).toBe(false)
})

it('does not attach the passive trigger when compact mode is off or auto-hide is off', () => {
  const compactOff = setup(false)
  movePointer(10)
  act(() => {
    vi.advanceTimersByTime(PEEK_OPEN_DELAY_MS + PEEK_HIDE_DELAY_MS)
  })
  expect(compactOff.current.peeking).toBe(false)

  const railRef = { current: document.createElement('nav') }
  const { result: autoHideOff } = renderHook(() => useAppRailAutoHide(false, railRef, true))
  movePointer(10)
  act(() => {
    vi.advanceTimersByTime(PEEK_OPEN_DELAY_MS + PEEK_HIDE_DELAY_MS)
  })
  expect(autoHideOff.current.peeking).toBe(false)
})
