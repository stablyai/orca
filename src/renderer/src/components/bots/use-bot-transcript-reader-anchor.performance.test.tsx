// @vitest-environment happy-dom
// Perf contract (Issue #61346): recording the bot transcript reader anchor on scroll must stay O(log N) in row layout reads instead of scanning every preceding message.
import { useRef } from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useBotTranscriptReaderAnchor } from './use-bot-transcript-reader-anchor'

function rectOf(top: number, height: number, width = 600): DOMRect {
  return {
    x: 0,
    y: top,
    top,
    bottom: top + height,
    left: 0,
    right: width,
    width,
    height,
    toJSON: () => ({})
  }
}

function installResizeObserverHarness(): { trigger: () => void } {
  let fire: (() => void) | null = null
  class StubResizeObserver implements ResizeObserver {
    constructor(cb: ResizeObserverCallback) {
      fire = () => cb([], this)
    }
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  vi.stubGlobal('ResizeObserver', StubResizeObserver)
  return {
    trigger: () => {
      fire?.()
    }
  }
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('anchors row 180 of 200 in O(log N) child layout reads and compensates scroll on resize', () => {
  const resize = installResizeObserverHarness()
  const scrollTo = vi.fn()
  let recordAnchor: (() => void) | null = null
  let scrollerEl: HTMLDivElement | null = null
  let contentEl: HTMLDivElement | null = null

  function Harness(): React.JSX.Element {
    const scrollRef = useRef<HTMLDivElement>(null)
    const contentRef = useRef<HTMLDivElement>(null)
    recordAnchor = useBotTranscriptReaderAnchor({
      scrollRef,
      contentRef,
      readerAtEnd: () => false,
      scrollTo
    })
    return (
      <div
        ref={(node) => {
          scrollRef.current = node
          scrollerEl = node
        }}
      >
        <div
          ref={(node) => {
            contentRef.current = node
            contentEl = node
          }}
        >
          {Array.from({ length: 200 }, (_, index) => (
            <div key={index} data-row={index} />
          ))}
        </div>
      </div>
    )
  }

  render(<Harness />)

  const edge = 100
  const rowHeight = 100
  let scrollTop = 18_050
  let shiftAbove180 = 0
  let growthAt180 = 0
  let childRectReads = 0

  Object.defineProperty(scrollerEl!, 'clientHeight', { value: 500, configurable: true })
  Object.defineProperty(scrollerEl!, 'scrollTop', {
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = value
    },
    configurable: true
  })
  scrollerEl!.getBoundingClientRect = () => rectOf(edge, 500)

  const rows = [...contentEl!.children]
  rows.forEach((row, index) => {
    row.getBoundingClientRect = () => {
      childRectReads += 1
      const extra = (index >= 180 ? shiftAbove180 : 0) + (index >= 181 ? growthAt180 : 0)
      const top = edge + index * rowHeight - scrollTop + extra
      return rectOf(top, rowHeight + (index === 180 ? growthAt180 : 0))
    }
  })

  recordAnchor!()

  // Binary search over 200 rows takes <= 12 layout reads (vs 181+ for a linear scan).
  expect(childRectReads).toBeLessThanOrEqual(12)

  // Shifting rows >= 180 by +40 and rows >= 181 by an additional +25 uniquely proves row 180 is the anchor.
  shiftAbove180 = 40
  growthAt180 = 25
  resize.trigger()

  expect(scrollTo).toHaveBeenCalledWith(18_090)
})

it('skips empty:hidden zero-rect rows and descends into partly hidden wrappers in O(log N) reads', () => {
  const resize = installResizeObserverHarness()
  const scrollTo = vi.fn()
  let recordAnchor: (() => void) | null = null
  let scrollerEl: HTMLDivElement | null = null
  let contentEl: HTMLDivElement | null = null
  const hiddenIndices = new Set([100, 178, 179, 185, 186])

  function Harness(): React.JSX.Element {
    const scrollRef = useRef<HTMLDivElement>(null)
    const contentRef = useRef<HTMLDivElement>(null)
    recordAnchor = useBotTranscriptReaderAnchor({
      scrollRef,
      contentRef,
      readerAtEnd: () => false,
      scrollTo
    })
    return (
      <div
        ref={(node) => {
          scrollRef.current = node
          scrollerEl = node
        }}
      >
        <div
          ref={(node) => {
            contentRef.current = node
            contentEl = node
          }}
        >
          {Array.from({ length: 200 }, (_, index) => (
            <div key={index} data-row={index}>
              {index === 180 ? (
                <>
                  <div data-part="above" />
                  <div data-part="visible" />
                </>
              ) : null}
            </div>
          ))}
        </div>
      </div>
    )
  }

  render(<Harness />)

  const edge = 100
  const rowHeight = 100
  const scrollTop = 18_050
  let childRectReads = 0
  let visiblePartShift = 0

  Object.defineProperty(scrollerEl!, 'clientHeight', { value: 500, configurable: true })
  Object.defineProperty(scrollerEl!, 'scrollTop', { get: () => scrollTop, configurable: true })
  scrollerEl!.getBoundingClientRect = () => rectOf(edge, 500)

  const rows = [...contentEl!.children]
  rows.forEach((row, index) => {
    row.getBoundingClientRect = () => {
      childRectReads += 1
      if (hiddenIndices.has(index)) {
        return rectOf(0, 0, 0)
      }
      return rectOf(edge + index * rowHeight - scrollTop, rowHeight)
    }
  })

  const row180 = rows[180]!
  const [abovePart, visiblePart] = [...row180.children]
  abovePart!.getBoundingClientRect = () => rectOf(50, 40)
  visiblePart!.getBoundingClientRect = () => rectOf(110 + visiblePartShift, 40)

  recordAnchor!()

  expect(childRectReads).toBeLessThanOrEqual(16)

  // Only the descended inner child shifts, confirming topRow descended into the partly hidden wrapper.
  visiblePartShift = 33
  resize.trigger()

  expect(scrollTo).toHaveBeenCalledWith(18_083)
})

it('handles top-of-list, scrolled-past-end, single-child, and empty boundaries in O(log N) reads', () => {
  const resize = installResizeObserverHarness()
  const scrollTo = vi.fn()
  let recordAnchor: (() => void) | null = null
  let scrollerEl: HTMLDivElement | null = null
  let contentEl: HTMLDivElement | null = null

  function Harness({ count }: { count: number }): React.JSX.Element {
    const scrollRef = useRef<HTMLDivElement>(null)
    const contentRef = useRef<HTMLDivElement>(null)
    recordAnchor = useBotTranscriptReaderAnchor({
      scrollRef,
      contentRef,
      readerAtEnd: () => false,
      scrollTo
    })
    return (
      <div
        ref={(node) => {
          scrollRef.current = node
          scrollerEl = node
        }}
      >
        <div
          ref={(node) => {
            contentRef.current = node
            contentEl = node
          }}
        >
          {Array.from({ length: count }, (_, index) => (
            <div key={index} data-row={index} />
          ))}
        </div>
      </div>
    )
  }

  const view = render(<Harness count={200} />)
  const edge = 100
  let scrollTop = 0
  let contentShift = 0
  let row0Shift = 0
  let row1ExtraShift = 0
  let childRectReads = 0

  Object.defineProperty(scrollerEl!, 'clientHeight', { value: 500, configurable: true })
  Object.defineProperty(scrollerEl!, 'scrollTop', { get: () => scrollTop, configurable: true })
  scrollerEl!.getBoundingClientRect = () => rectOf(edge, 500)
  contentEl!.getBoundingClientRect = () => rectOf(edge - scrollTop + contentShift, 20_000)

  const bindRows = (): void => {
    ;[...contentEl!.children].forEach((row, index) => {
      row.getBoundingClientRect = () => {
        childRectReads += 1
        const extra = (index >= 0 ? row0Shift : 0) + (index >= 1 ? row1ExtraShift : 0)
        return rectOf(edge + index * 100 - scrollTop + extra, 100)
      }
    })
  }

  // 1. All 200 rows below edge (top of scroll) -> anchors index 0 in O(log N) reads.
  bindRows()
  recordAnchor!()
  expect(childRectReads).toBeLessThanOrEqual(12)
  row0Shift = 15
  row1ExtraShift = 10
  resize.trigger()
  expect(scrollTo).toHaveBeenLastCalledWith(15)

  // 2. Scrolled past all 200 rows -> falls back to content container in O(log N) reads.
  scrollTop = 25_000
  row0Shift = 0
  row1ExtraShift = 0
  childRectReads = 0
  recordAnchor!()
  expect(childRectReads).toBeLessThanOrEqual(12)
  contentShift = 22
  resize.trigger()
  expect(scrollTo).toHaveBeenLastCalledWith(25_022)

  // 3. Single child -> anchors index 0 when bottom > edge.
  view.rerender(<Harness count={1} />)
  scrollTop = 10
  contentShift = 0
  row0Shift = 0
  childRectReads = 0
  bindRows()
  recordAnchor!()
  expect(childRectReads).toBe(1)
  row0Shift = 18
  resize.trigger()
  expect(scrollTo).toHaveBeenLastCalledWith(28)

  // 4. Empty container -> falls back to content without throwing.
  view.rerender(<Harness count={0} />)
  scrollTop = 5
  contentShift = 0
  recordAnchor!()
  contentShift = 12
  resize.trigger()
  expect(scrollTo).toHaveBeenLastCalledWith(17)
})
