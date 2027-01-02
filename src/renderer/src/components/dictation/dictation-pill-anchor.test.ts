// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useDictationPillPlace, type DictationPillAnchor } from './dictation-pill-anchor'

class FakeResizeObserver {
  readonly observed = new Set<Element>()

  observe(target: Element): void {
    this.observed.add(target)
  }

  unobserve(target: Element): void {
    this.observed.delete(target)
  }

  disconnect(): void {
    this.observed.clear()
  }
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
})

afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

it('falls back to unplaced when anchor.element is missing', () => {
  const anchor: DictationPillAnchor = {
    element: document.createElement('div'),
    placement: 'above',
    resolve: () => null
  }
  Reflect.deleteProperty(anchor, 'element')

  const { result, unmount } = renderHook(() => useDictationPillPlace(anchor))

  expect(result.current).toEqual({ box: null, overPopover: false })
  unmount()
})

it('keeps placement from resolve() when anchor.element is missing', () => {
  const composer = document.createElement('div')
  composer.getBoundingClientRect = () => new DOMRect(100, 200, 300, 40)
  composer.checkVisibility = () => true
  document.body.append(composer)

  const anchor: DictationPillAnchor = {
    element: document.createElement('div'),
    placement: 'above',
    resolve: () => composer
  }
  Reflect.deleteProperty(anchor, 'element')

  const { result, unmount } = renderHook(() => useDictationPillPlace(anchor))

  expect(result.current).toEqual({
    box: { left: 250, bottom: window.innerHeight - 192, width: 268 },
    overPopover: false
  })
  unmount()
})
