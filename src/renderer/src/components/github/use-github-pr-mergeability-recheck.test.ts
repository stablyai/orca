// @vitest-environment happy-dom

import { afterEach, expect, it, vi } from 'vitest'
import { observeSurfaceOnScreen } from './use-github-pr-mergeability-recheck'

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

it('treats a cell clipped by a scrolling list as hidden until the observer reports it in view', () => {
  let report: (isIntersecting: boolean) => void = () => {}
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        report = (isIntersecting) => callback([{ isIntersecting }])
      }
      observe(): void {}
      disconnect(): void {}
    }
  )
  const cell = document.createElement('div')
  document.body.append(cell)
  // Inside the window, as a clipped row of an overflow list still is.
  cell.getBoundingClientRect = () => new DOMRect(10, 10, 80, 20)
  const onReveal = vi.fn()
  const onScreen = observeSurfaceOnScreen(cell, onReveal)

  expect(onScreen.isVisible()).toBe(false)
  report(false)
  expect(onScreen.isVisible()).toBe(false)
  report(true)
  expect(onScreen.isVisible()).toBe(true)
  expect(onReveal).toHaveBeenCalledTimes(1)
  report(false)
  expect(onScreen.isVisible()).toBe(false)
})
