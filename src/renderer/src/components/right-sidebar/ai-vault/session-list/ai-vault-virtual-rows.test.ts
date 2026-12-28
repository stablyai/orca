// @vitest-environment happy-dom

import { Virtualizer } from '@tanstack/react-virtual'
import { describe, expect, it } from 'vitest'
import {
  extractVaultVirtualRowIndexes,
  getVaultStickyHeaderTrackHeight,
  getVaultStickyOcclusionBottom,
  scrollVaultRowIntoView,
  syncVaultStickyScrollPadding
} from './ai-vault-virtual-rows'

function createRealVirtualizer(args: {
  sizes: readonly number[]
  viewportHeight: number
  initialOffset: number
  stickyHeaderIndexes: readonly number[]
}): { virtualizer: Virtualizer<Element, Element>; scroller: HTMLDivElement } {
  const { sizes, viewportHeight, initialOffset, stickyHeaderIndexes } = args
  const scroller = document.createElement('div')
  scroller.scrollTop = initialOffset
  let scrollOffset = initialOffset
  let notifyOffset: ((offset: number, isScrolling: boolean) => void) | null = null

  const virtualizer = new Virtualizer<Element, Element>({
    count: sizes.length,
    getScrollElement: () => scroller,
    estimateSize: (index) => sizes[index] ?? 32,
    overscan: sizes.length,
    initialOffset,
    initialRect: { width: 320, height: viewportHeight },
    rangeExtractor: (range) => extractVaultVirtualRowIndexes({ range, stickyHeaderIndexes }),
    observeElementRect: (_instance, cb) => {
      cb({ width: 320, height: viewportHeight })
      return () => {}
    },
    observeElementOffset: (_instance, cb) => {
      notifyOffset = cb
      cb(scrollOffset, false)
      return () => {
        notifyOffset = null
      }
    },
    scrollToFn: (offset, { adjustments = 0 }) => {
      const maxOffset = Math.max(0, virtualizer.getTotalSize() - viewportHeight)
      const clamped = Math.max(0, Math.min(offset + adjustments, maxOffset))
      scrollOffset = clamped
      scroller.scrollTop = clamped
      notifyOffset?.(clamped, false)
    }
  })
  Object.defineProperty(scroller, 'clientHeight', {
    get: () => viewportHeight,
    configurable: true
  })
  Object.defineProperty(scroller, 'scrollHeight', {
    get: () => virtualizer.getTotalSize(),
    configurable: true
  })
  virtualizer._didMount()
  virtualizer._willUpdate()
  sizes.forEach((size, index) => virtualizer.resizeItem(index, size))
  return { virtualizer, scroller }
}

describe('scrollVaultRowIntoView & sticky tracks', () => {
  it('bounds the previous taller host header track so clamped bottom scroll leaves owner header and session unoccluded', () => {
    const sizes = [32, 32, 98, 68, 32, 98]
    const stickyHeaderIndexes = [0, 1, 3, 4]
    const viewportHeight = 150
    const { virtualizer, scroller } = createRealVirtualizer({
      sizes,
      viewportHeight,
      initialOffset: 12,
      stickyHeaderIndexes
    })

    scrollVaultRowIntoView({
      virtualizer,
      stickyHeaderIndexes,
      index: 5
    })

    expect(virtualizer.scrollOffset).toBe(210)
    expect(scroller.scrollTop).toBe(210)
    // Header 3 (68px, 162..230) must stop cleanly at owner header 4 (230..262).
    expect(getVaultStickyHeaderTrackHeight(virtualizer, stickyHeaderIndexes, 3)).toBe(68)
    const occlusionBottom = getVaultStickyOcclusionBottom({
      measurements: virtualizer.measurementsCache,
      stickyHeaderIndexes,
      scrollOffset: virtualizer.scrollOffset ?? 0,
      totalSize: virtualizer.getTotalSize()
    })
    expect(occlusionBottom).toBe(230)
    const ownerHeader = virtualizer.measurementsCache[4]!
    const targetSession = virtualizer.measurementsCache[5]!
    expect(ownerHeader.start).toBeGreaterThanOrEqual(occlusionBottom)
    expect(targetSession.start).toBeGreaterThanOrEqual(occlusionBottom)
    expect(targetSession.end).toBeLessThanOrEqual((virtualizer.scrollOffset ?? 0) + viewportHeight)
  })

  it('aligns to start when end alignment would pin a wrapped owner header over the target session', () => {
    const sizes = [32, 98, 68, 98]
    const stickyHeaderIndexes = [0, 2]
    const { virtualizer } = createRealVirtualizer({
      sizes,
      viewportHeight: 150,
      initialOffset: 0,
      stickyHeaderIndexes
    })

    scrollVaultRowIntoView({
      virtualizer,
      stickyHeaderIndexes,
      index: 3
    })

    expect(virtualizer.options.scrollPaddingStart).toBe(68)
    expect(virtualizer.scrollOffset).toBe(130)
    expect(getVaultStickyHeaderTrackHeight(virtualizer, stickyHeaderIndexes, 2)).toBe(166)
    const occlusionBottom = getVaultStickyOcclusionBottom({
      measurements: virtualizer.measurementsCache,
      stickyHeaderIndexes,
      scrollOffset: virtualizer.scrollOffset ?? 0,
      totalSize: virtualizer.getTotalSize()
    })
    expect(occlusionBottom).toBe(198)
    expect(virtualizer.measurementsCache[3]!.start).toBeGreaterThanOrEqual(occlusionBottom)
  })

  it('pushes an active header upward across its section track before the next group header reaches top', () => {
    const sizes = [68, 98, 98, 32, 98]
    const stickyHeaderIndexes = [0, 3]
    const { virtualizer } = createRealVirtualizer({
      sizes,
      viewportHeight: 150,
      initialOffset: 0,
      stickyHeaderIndexes
    })

    expect(getVaultStickyHeaderTrackHeight(virtualizer, stickyHeaderIndexes, 0)).toBe(264)
    expect(
      getVaultStickyOcclusionBottom({
        measurements: virtualizer.measurementsCache,
        stickyHeaderIndexes,
        scrollOffset: 150,
        totalSize: virtualizer.getTotalSize()
      })
    ).toBe(218)
    expect(
      getVaultStickyOcclusionBottom({
        measurements: virtualizer.measurementsCache,
        stickyHeaderIndexes,
        scrollOffset: 230,
        totalSize: virtualizer.getTotalSize()
      })
    ).toBe(264)
    expect(
      getVaultStickyOcclusionBottom({
        measurements: virtualizer.measurementsCache,
        stickyHeaderIndexes,
        scrollOffset: 264,
        totalSize: virtualizer.getTotalSize()
      })
    ).toBe(296)
  })

  it('scrolls up cleanly below the active sticky header when stepping backward', () => {
    const sizes = [68, 98, 32, 98]
    const stickyHeaderIndexes = [0, 2]
    const { virtualizer } = createRealVirtualizer({
      sizes,
      viewportHeight: 150,
      initialOffset: 110,
      stickyHeaderIndexes
    })

    scrollVaultRowIntoView({
      virtualizer,
      stickyHeaderIndexes,
      index: 1
    })

    expect(virtualizer.options.scrollPaddingStart).toBe(68)
    expect(virtualizer.scrollOffset).toBe(0)
    expect(
      getVaultStickyOcclusionBottom({
        measurements: virtualizer.measurementsCache,
        stickyHeaderIndexes,
        scrollOffset: 0,
        totalSize: virtualizer.getTotalSize()
      })
    ).toBe(68)
  })
})

describe('syncVaultStickyScrollPadding', () => {
  it('sets scrollPaddingStart to the measured active header height or zero when unpinned', () => {
    const sizes = [68, 98, 32]
    const { virtualizer } = createRealVirtualizer({
      sizes,
      viewportHeight: 300,
      initialOffset: 0,
      stickyHeaderIndexes: [0, 2]
    })

    syncVaultStickyScrollPadding(virtualizer, 0)
    expect(virtualizer.options.scrollPaddingStart).toBe(68)

    syncVaultStickyScrollPadding(virtualizer, 2)
    expect(virtualizer.options.scrollPaddingStart).toBe(32)

    syncVaultStickyScrollPadding(virtualizer, null)
    expect(virtualizer.options.scrollPaddingStart).toBe(0)
  })
})
