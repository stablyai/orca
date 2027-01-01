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

it('falls back to unplaced when an anchor element is missing', () => {
  const anchor: DictationPillAnchor = {
    placement: 'above',
    resolve: () => null
  }

  const { result, unmount } = renderHook(() => useDictationPillPlace(anchor))

  expect(result.current).toEqual({ box: null, overPopover: false })
  unmount()
})

it('marks the start page from the resolved element when anchor.element is missing', () => {
  const startPage = document.createElement('div')
  startPage.setAttribute('data-start-page', '')
  const composer = document.createElement('div')
  startPage.append(composer)
  document.body.append(startPage)

  const anchor: DictationPillAnchor = {
    placement: 'above',
    resolve: () => composer
  }

  const { unmount } = renderHook(() => useDictationPillPlace(anchor))

  expect(startPage.hasAttribute('data-dictation-open')).toBe(true)
  unmount()
  expect(startPage.hasAttribute('data-dictation-open')).toBe(false)
})
