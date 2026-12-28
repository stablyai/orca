import { describe, expect, it } from 'vitest'
import { Virtualizer, type VirtualItem } from '@tanstack/react-virtual'
import { createAnchorShift, fallbackAnchorOffset } from './use-native-chat-fallback-anchor'

function layout(rows: readonly (readonly [key: string, size: number])[]): VirtualItem[] {
  let start = 0
  return rows.map(([key, size], index) => {
    const item = { key, index, start, size, end: start + size, lane: 0 }
    start += size
    return item
  })
}

const drawn = layout([
  ['earlier', 100],
  ['update', 300],
  ['reply', 200],
  ['prompt', 600]
])
const previous = { keys: ['earlier', 'update', 'reply', 'prompt'], rows: drawn }
// An older page landed and took the row being read into its fold.
const merged = layout([
  ['older-prompt', 2000],
  ['fold', 30],
  ['reply', 200],
  ['prompt', 600]
])
const keys = merged.map((row) => String(row.key))

describe('fallbackAnchorOffset', () => {
  it.each([
    {
      reader: 'moved past the last reported offset',
      reported: 350,
      measured: 0,
      live: 310,
      target: 1940
    },
    { reader: 'moved past the dropped row', reported: 350, measured: 0, live: 60, target: 1690 },
    {
      reader: 'moved while rows were measured',
      reported: 350,
      measured: 300,
      live: 610,
      target: 1940
    }
  ])('holds the surviving row for a reader who $reader', ({ reported, measured, live, target }) => {
    expect(
      fallbackAnchorOffset({
        previous,
        keys,
        measure: () => merged,
        anchorShift: 0,
        renderOffset: reported,
        currentOffset: reported + measured,
        liveOffset: live,
        viewportHeight: 500
      })
    ).toBe(target)
  })

  it('leaves a reader the virtualizer anchored when React renders the list again before committing', () => {
    const folded = layout([
      ['fold', 30],
      ['reply', 200],
      ['prompt', 600]
    ])
    const options = (rows: readonly VirtualItem[]) => ({
      count: rows.length,
      getScrollElement: () => null,
      estimateSize: (index: number) => rows[index]!.size,
      getItemKey: (index: number) => String(rows[index]!.key),
      anchorTo: 'end' as const,
      scrollEndThreshold: -1,
      scrollToFn: () => {},
      observeElementRect: () => {},
      observeElementOffset: () => {}
    })
    const virtualizer = new Virtualizer<HTMLDivElement, Element>(options(drawn))
    virtualizer.scrollRect = { width: 600, height: 500 }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: anchoring reads only its geometry.
    virtualizer.scrollElement = {
      scrollTop: 450,
      scrollHeight: 1200,
      clientHeight: 500
    } as unknown as HTMLDivElement
    virtualizer.scrollOffset = 450
    virtualizer.getTotalSize()
    const shift = createAnchorShift()
    const renderFolded = () => {
      const before = virtualizer.scrollOffset
      virtualizer.setOptions(options(folded))
      shift.rendered(before, virtualizer.scrollOffset)
    }
    renderFolded()
    renderFolded()
    // Inside the dropped "earlier" row of the old layout.
    expect(virtualizer.scrollOffset).toBe(80)
    expect(
      fallbackAnchorOffset({
        previous,
        keys: folded.map((row) => String(row.key)),
        measure: () => folded,
        anchorShift: shift.commit(),
        renderOffset: 80,
        currentOffset: 80,
        liveOffset: 80,
        viewportHeight: 500
      })
    ).toBeNull()
  })
})
