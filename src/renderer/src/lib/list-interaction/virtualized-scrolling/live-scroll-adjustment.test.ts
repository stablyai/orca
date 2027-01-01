import { describe, expect, it } from 'vitest'
import { Virtualizer } from '@tanstack/react-virtual'
import {
  createLiveScrollToFn,
  isRowAboveReader,
  jumpToRow,
  markLayoutCommitted,
  noteReaderTravel,
  readerMovedBeforeCommit,
  scrollForInnerGrowth
} from './live-scroll-adjustment'

const VIEWPORT = 400

/** A real virtualizer over ten 100 px rows and a scroller that clamps as a browser does. */
function transcript({ rows = 10, scrollTop }: { rows?: number; scrollTop: number }) {
  let report: (offset: number, isScrolling: boolean) => void = () => {}
  let keys = Array.from({ length: rows }, (_, index) => `row-${index}`)
  const sizes = new Map(keys.map((key) => [key, 100]))
  const scroller = {
    scrollTop,
    scrollHeight: rows * 100,
    clientHeight: VIEWPORT,
    // A command stays in flight until a frame or scroll event, neither of which comes by itself.
    ownerDocument: {
      defaultView: { requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} }
    },
    scrollTo({ top }: { top: number }) {
      scroller.scrollTop = Math.max(0, Math.min(top, scroller.scrollHeight - VIEWPORT))
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the virtualizer reads only these members.
  const element = scroller as unknown as HTMLDivElement
  const scrollToFn = createLiveScrollToFn({ mark: () => {} })
  const options = () => {
    const current = keys
    return {
      count: current.length,
      getScrollElement: () => element,
      estimateSize: () => 100,
      getItemKey: (index: number) => current[index]!,
      initialOffset: scrollTop,
      anchorTo: 'end' as const,
      scrollEndThreshold: -1,
      scrollToFn,
      observeElementRect: (_: unknown, onRect: (rect: { width: number; height: number }) => void) =>
        onRect({ width: 600, height: VIEWPORT }),
      observeElementOffset: (_: unknown, onOffset: typeof report) => {
        report = onOffset
      },
      // The app re-renders on every notify, which rebuilds the layout.
      onChange: (instance: Virtualizer<HTMLDivElement, Element>) => void instance.getTotalSize()
    }
  }
  const virtualizer = new Virtualizer<HTMLDivElement, Element>(options())
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, instance) =>
    !readerMovedBeforeCommit(instance) && isRowAboveReader(item, instance)
  virtualizer._willUpdate()
  virtualizer.getTotalSize()
  report(scrollTop, false)
  markLayoutCommitted(virtualizer)
  return {
    scroller,
    virtualizer,
    /** The scroll event for wherever the scroller is now. */
    scrollEvent: () => report(scroller.scrollTop, true),
    /** Lays the row out at its new height, then lets the virtualizer measure it. */
    resize(key: string, size: number, { measure = true } = {}) {
      scroller.scrollHeight += size - sizes.get(key)!
      sizes.set(key, size)
      scroller.scrollTop = Math.min(scroller.scrollTop, scroller.scrollHeight - VIEWPORT)
      if (measure) {
        virtualizer.resizeItem(keys.indexOf(key), size)
      }
    },
    /** Renders older rows above, as far as the commit's row refs. */
    renderOlder(older: string[]) {
      keys = [...older, ...keys]
      older.forEach((key) => sizes.set(key, 100))
      virtualizer.setOptions(options())
      virtualizer.getTotalSize()
      scroller.scrollHeight += older.length * 100
    },
    commit() {
      noteReaderTravel(virtualizer)
      virtualizer._willUpdate()
      markLayoutCommitted(virtualizer)
    },
    /** A tool run inside the row grows above the reader and scrolls for it, unmeasured by the list. */
    growInside(key: string, delta: number) {
      this.resize(key, sizes.get(key)! + delta, { measure: false })
      const row = {
        isConnected: true,
        getAttribute: () => String(keys.indexOf(key)),
        getBoundingClientRect: () => ({ height: sizes.get(key)! })
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only its index, height and connection are read.
      virtualizer.elementsCache.set(key, row as unknown as Element)
      scrollForInnerGrowth(element, delta)
    }
  }
}

describe('scroll compensation while the reader is moving', () => {
  it('keeps a row growing above the reader from moving the view during an upward scroll', () => {
    const chat = transcript({ scrollTop: 500 })
    chat.scroller.scrollTop = 470
    chat.resize('row-1', 2100)
    expect(chat.scroller.scrollTop).toBe(2470)
  })

  it('counts a row as above when the browser rounded away the last fraction of it', () => {
    const chat = transcript({ scrollTop: 299.625 })
    chat.resize('row-2', 900)
    expect(chat.scroller.scrollTop).toBe(1099.625)
  })

  it('does not subtract a shrink again once the browser clamped to the new end', () => {
    const chat = transcript({ scrollTop: 600 })
    chat.resize('row-0', 20, { measure: false })
    chat.virtualizer.resizeItem(0, 20)
    expect(chat.scroller.scrollTop).toBe(520)
  })

  it('carries a correction held during a bounce to where the reader has moved', () => {
    const chat = transcript({ scrollTop: 600 })
    chat.scroller.scrollTop = 630
    chat.scrollEvent()
    chat.scroller.scrollTop = 580
    chat.resize('row-0', 300)
    expect(chat.scroller.scrollTop).toBe(580)
    // Ends at 600 of the held layout's 780: above the reader only with the hold counted.
    chat.resize('row-3', 150)
    chat.scrollEvent()
    expect(chat.scroller.scrollTop).toBe(830)
  })

  it('takes growth inside the row being read for that row alone', () => {
    const chat = transcript({ scrollTop: 550 })
    chat.growInside('row-5', 200)
    // Below the reader, though the scroller is now past where this row was laid out.
    chat.resize('row-6', 400)
    expect(chat.scroller.scrollTop).toBe(750)
    chat.virtualizer.resizeItem(5, 300)
    expect(chat.scroller.scrollTop).toBe(750)
    chat.resize('row-1', 150)
    expect(chat.scroller.scrollTop).toBe(800)
  })

  it('does not scroll again for that growth when the reader passes the row before it is measured', () => {
    const chat = transcript({ rows: 20, scrollTop: 550 })
    chat.growInside('row-5', 200)
    chat.scroller.scrollTop = 850
    chat.scrollEvent()
    chat.virtualizer.resizeItem(5, 300)
    expect(chat.scroller.scrollTop).toBe(850)
    chat.resize('row-1', 150)
    expect(chat.scroller.scrollTop).toBe(900)
  })

  it('keeps that growth to its row when older rows land before it is measured', () => {
    const chat = transcript({ scrollTop: 550 })
    chat.growInside('row-5', 200)
    chat.scrollEvent()
    chat.renderOlder(['old-0', 'old-1'])
    chat.commit()
    chat.resize('row-6', 400)
    chat.virtualizer.resizeItem(7, 300)
    expect(chat.scroller.scrollTop).toBe(950)
  })

  it('judges a row against an unreported jump, not the place the reader left', () => {
    const up = transcript({ scrollTop: 600 })
    up.scroller.scrollTop = 100
    up.resize('row-3', 300)
    expect(up.scroller.scrollTop).toBe(100)

    const down = transcript({ rows: 20, scrollTop: 100 })
    down.scroller.scrollTop = 900
    down.resize('row-3', 300)
    expect(down.scroller.scrollTop).toBe(1100)

    const fromInside = transcript({ rows: 20, scrollTop: 150 })
    fromInside.scroller.scrollTop = 300
    fromInside.resize('row-1', 2100)
    expect(fromInside.scroller.scrollTop).toBe(2300)
  })

  it('counts rows measured in the commit that prepends older history', () => {
    const chat = transcript({ scrollTop: 50 })
    chat.renderOlder(['old-0', 'old-1', 'old-2'])
    chat.resize('old-2', 700)
    chat.resize('old-1', 200)
    chat.commit()
    expect(chat.scroller.scrollTop).toBe(1050)
  })

  it('counts older rows shorter than expected when the reader is at the very top', () => {
    const chat = transcript({ scrollTop: 0 })
    chat.renderOlder(['old-0', 'old-1', 'old-2'])
    chat.resize('old-2', 76)
    chat.resize('old-1', 110)
    chat.resize('old-0', 76)
    chat.commit()
    expect(chat.scroller.scrollTop).toBe(262)
  })

  it('keeps a jump on its row when older rows land before its scroll event', () => {
    const chat = transcript({ rows: 20, scrollTop: 900 })
    jumpToRow(chat.virtualizer, 4, 'start')
    chat.renderOlder(['old-0', 'old-1', 'old-2'])
    chat.resize('old-2', 76)
    chat.commit()
    expect(chat.scroller.scrollTop).toBe(676)
  })

  it('adds a scroll not reported yet to where older rows land', () => {
    const chat = transcript({ scrollTop: 80 })
    chat.scroller.scrollTop = 60
    chat.renderOlder(['old-0', 'old-1', 'old-2'])
    chat.resize('old-2', 76)
    chat.resize('old-1', 110)
    chat.commit()
    expect(chat.scroller.scrollTop).toBe(346)

    const unmeasured = transcript({ scrollTop: 80 })
    unmeasured.scroller.scrollTop = 60
    unmeasured.renderOlder(['old-0'])
    unmeasured.commit()
    expect(unmeasured.scroller.scrollTop).toBe(160)
  })
})
