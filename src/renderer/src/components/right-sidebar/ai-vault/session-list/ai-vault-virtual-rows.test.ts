import { describe, expect, it } from 'vitest'
import {
  scrollVaultRowIntoView,
  syncVaultStickyScrollPadding,
  type VaultRowScrollTarget
} from './ai-vault-virtual-rows'

function makeScrollTarget(
  measurements: { start: number; end: number; size: number }[],
  scrollOffset: number,
  viewportHeight = 300
): { virtualizer: VaultRowScrollTarget; calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    virtualizer: {
      options: { scrollPaddingStart: 32 },
      measurementsCache: measurements,
      scrollOffset,
      scrollRect: { height: viewportHeight },
      scrollToIndex: (index, options) => {
        calls.push(`index:${index}:${options?.align ?? 'auto'}`)
      }
    }
  }
}

describe('scrollVaultRowIntoView', () => {
  it('syncs scrollPaddingStart to a wrapped sticky header and always delegates to scrollToIndex', () => {
    const { virtualizer, calls } = makeScrollTarget(
      [
        { start: 0, end: 68, size: 68 },
        { start: 68, end: 166, size: 98 },
        { start: 166, end: 240, size: 74 },
        { start: 240, end: 338, size: 98 }
      ],
      200
    )

    scrollVaultRowIntoView({
      virtualizer,
      stickyHeaderIndexes: [0],
      activeStickyHeaderIndex: 0,
      index: 3
    })

    expect(virtualizer.options.scrollPaddingStart).toBe(68)
    expect(calls).toEqual(['index:3:auto'])
  })

  it('aligns to start when stepping up into a shorter header while covered by a taller pinned header', () => {
    const { virtualizer, calls } = makeScrollTarget(
      [
        { start: 0, end: 32, size: 32 },
        { start: 32, end: 130, size: 98 },
        { start: 130, end: 198, size: 68 }
      ],
      80
    )

    scrollVaultRowIntoView({
      virtualizer,
      stickyHeaderIndexes: [0, 2],
      activeStickyHeaderIndex: 2,
      index: 1
    })

    expect(virtualizer.options.scrollPaddingStart).toBe(32)
    expect(calls).toEqual(['index:1:start'])
  })

  it('aligns to start when end alignment would pin a taller intervening host header over the target', () => {
    const measurements = [
      { start: 0, end: 32, size: 32 },
      { start: 32, end: 64, size: 32 },
      { start: 64, end: 162, size: 98 },
      { start: 162, end: 230, size: 68 },
      { start: 230, end: 262, size: 32 },
      { start: 262, end: 360, size: 98 }
    ]

    const narrow = makeScrollTarget(measurements, 12, 150)
    scrollVaultRowIntoView({
      virtualizer: narrow.virtualizer,
      stickyHeaderIndexes: [0, 1, 3, 4],
      activeStickyHeaderIndex: 0,
      index: 5
    })
    expect(narrow.virtualizer.options.scrollPaddingStart).toBe(32)
    expect(narrow.calls).toEqual(['index:5:start'])

    const tall = makeScrollTarget(measurements, 12, 300)
    scrollVaultRowIntoView({
      virtualizer: tall.virtualizer,
      stickyHeaderIndexes: [0, 1, 3, 4],
      activeStickyHeaderIndex: 0,
      index: 5
    })
    expect(tall.virtualizer.options.scrollPaddingStart).toBe(32)
    expect(tall.calls).toEqual(['index:5:auto'])
  })
})

describe('syncVaultStickyScrollPadding', () => {
  it('sets scrollPaddingStart to the measured active header height or zero when unpinned', () => {
    const { virtualizer } = makeScrollTarget(
      [
        { start: 0, end: 68, size: 68 },
        { start: 68, end: 166, size: 98 },
        { start: 166, end: 198, size: 32 }
      ],
      0
    )

    syncVaultStickyScrollPadding(virtualizer, 0)
    expect(virtualizer.options.scrollPaddingStart).toBe(68)

    syncVaultStickyScrollPadding(virtualizer, 2)
    expect(virtualizer.options.scrollPaddingStart).toBe(32)

    syncVaultStickyScrollPadding(virtualizer, null)
    expect(virtualizer.options.scrollPaddingStart).toBe(0)
  })
})
