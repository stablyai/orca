// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useTabStripOverflowNavigation } from './tab-strip-overflow-navigation'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function Strip({ count, active }: { count: number; active: string }) {
  const slotIds = Array.from({ length: count }, (_, index) => String(index))
  const { tabStripRef } = useTabStripOverflowNavigation({
    activeVisibleTabId: active,
    activeDockSlotId: active,
    layoutKey: slotIds.join(','),
    slotIds,
    worktreeId: 'test'
  })
  return (
    <div ref={tabStripRef}>
      {slotIds.map((id) => (
        <div key={id} data-tab-strip-slot={id} data-tab-id={id} />
      ))}
    </div>
  )
}

it('keeps a newer selection in view when the last tab still has a pending layout frame', () => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
  const { container, rerender } = render(<Strip count={4} active="0" />)
  const strip = container.firstElementChild!
  Object.defineProperties(strip, {
    clientWidth: { value: 250 },
    scrollWidth: { get: () => strip.childElementCount * 150 }
  })
  strip.firstElementChild!.getBoundingClientRect = () => new DOMRect(-strip.scrollLeft, 0, 150, 32)

  rerender(<Strip count={5} active="4" />)
  expect(strip.scrollLeft).toBe(500)
  rerender(<Strip count={5} active="0" />)
  expect(strip.scrollLeft).toBe(0)
  act(() => {
    vi.advanceTimersToNextFrame()
  })
  expect(strip.scrollLeft).toBe(0)
})
