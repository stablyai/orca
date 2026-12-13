import { describe, expect, it } from 'vitest'
import { scrollVaultRowIntoView, type VaultRowScrollTarget } from './ai-vault-virtual-rows'

function makeScrollTarget(
  measurements: { start: number; end: number; size: number }[],
  scrollOffset: number,
  viewportHeight = 300
): { virtualizer: VaultRowScrollTarget; calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    virtualizer: {
      measurementsCache: measurements,
      scrollOffset,
      scrollRect: { height: viewportHeight },
      scrollToIndex: (index, options) => {
        calls.push(`index:${index}:${options?.align ?? 'auto'}`)
      },
      scrollToOffset: (offset, options) => {
        calls.push(`offset:${offset}:${options?.align ?? 'auto'}`)
      }
    }
  }
}

describe('scrollVaultRowIntoView', () => {
  it('clears a wrapped sticky header taller than 32px when scrolling up to a covered row', () => {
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

    expect(calls).toEqual(['offset:172:start'])
  })

  it('keeps single-line 32px sticky inset and skips scrolling when already clear', () => {
    const measurements = [
      { start: 0, end: 32, size: 32 },
      { start: 32, end: 130, size: 98 },
      { start: 220, end: 318, size: 98 },
      { start: 240, end: 338, size: 98 }
    ]

    const clear = makeScrollTarget(measurements, 200)
    scrollVaultRowIntoView({
      virtualizer: clear.virtualizer,
      stickyHeaderIndexes: [0],
      activeStickyHeaderIndex: 0,
      index: 3
    })
    expect(clear.calls).toEqual([])

    const covered = makeScrollTarget(measurements, 200)
    scrollVaultRowIntoView({
      virtualizer: covered.virtualizer,
      stickyHeaderIndexes: [0],
      activeStickyHeaderIndex: 0,
      index: 2
    })
    expect(covered.calls).toEqual(['offset:188:start'])
  })

  it('aligns a row clipped at the viewport bottom to the end', () => {
    const { virtualizer, calls } = makeScrollTarget(
      [
        { start: 0, end: 32, size: 32 },
        { start: 420, end: 518, size: 98 }
      ],
      200
    )

    scrollVaultRowIntoView({
      virtualizer,
      stickyHeaderIndexes: [0],
      activeStickyHeaderIndex: 0,
      index: 1
    })

    expect(calls).toEqual(['index:1:end'])
  })
})
