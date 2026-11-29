// @vitest-environment happy-dom

import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { SettingsGroup, SettingsGroupScrollRows } from './SettingsGroup'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function renderRows(count: number): HTMLElement {
  const rows = Array.from({ length: count }, (_, index) => (
    <div key={index} data-settings-row="" data-index={index}>
      Row {index + 1}
    </div>
  ))
  const { container } = render(
    <SettingsGroup title="List">
      <SettingsGroupScrollRows rowCount={rows.length}>{rows}</SettingsGroupScrollRows>
    </SettingsGroup>
  )
  return container
}

it('renders five or fewer rows as plain card rows', () => {
  const container = renderRows(5)
  expect(container.querySelector('[data-settings-scroll-rows]')).toBeNull()
  const body = container.querySelector('[data-settings-group-body]')
  expect(body?.children).toHaveLength(5)
})

it('caps six or more rows in a scroller that keeps every row', () => {
  const container = renderRows(8)
  const wrapper = container.querySelector('[data-settings-scroll-rows]')
  const scroller = wrapper?.firstElementChild
  expect(scroller?.className).toContain('overflow-y-auto')
  expect(scroller?.className).toContain('scrollbar-sleek')
  expect(wrapper?.querySelectorAll('[data-settings-row]')).toHaveLength(8)
})

it('caps the scroller where the sixth row starts and refits on resize', () => {
  // Rows of uneven height (a wrapped or install row is taller); the cap follows real layout.
  let tops = [0, 44, 88, 150, 194, 238, 282, 326]
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    const index = this.dataset.index
    const top = index === undefined ? 0 : tops[Number(index)]
    return {
      top,
      bottom: top,
      left: 0,
      right: 0,
      width: 0,
      height: 0,
      x: 0,
      y: top,
      toJSON: () => ({})
    }
  })
  const resizeCallbacks: (() => void)[] = []
  const disconnect = vi.fn()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(cb: () => void) {
        resizeCallbacks.push(cb)
      }
      observe(): void {}
      disconnect = disconnect
    }
  )
  const container = renderRows(8)
  const scroller = container.querySelector<HTMLElement>('[data-settings-scroll-rows] > div')
  expect(scroller?.style.maxHeight).toBe('238px')

  // When a row wraps or adds an install line, the cap follows the new sixth-row top.
  tops = [0, 44, 88, 180, 224, 268, 312, 356]
  resizeCallbacks.forEach((cb) => cb())
  expect(scroller?.style.maxHeight).toBe('268px')

  // While hidden (zero layout rects), the scroller does not clamp itself to 0px.
  tops = [0, 0, 0, 0, 0, 0, 0, 0]
  resizeCallbacks.forEach((cb) => cb())
  expect(scroller?.style.maxHeight).toBe('')
})
