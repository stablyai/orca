import { describe, expect, it } from 'vitest'
import {
  scrollVaultRowIntoView,
  syncVaultStickyScrollPadding,
  type VaultRowScrollTarget
} from './ai-vault-virtual-rows'

function makeScrollTarget(
  measurements: { start: number; end: number; size: number }[],
  scrollOffset: number
): { virtualizer: VaultRowScrollTarget; calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    virtualizer: {
      options: { scrollPaddingStart: 32 },
      measurementsCache: measurements,
      scrollOffset,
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
