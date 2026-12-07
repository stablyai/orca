// @vitest-environment happy-dom
// Perf contract for #58942 (STA-16737): an outer seam watches only the tab groups whose rows reach it, and an
// inner split that only changes widths does not re-measure its rows.

import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ResizeHandle } from './PaneSplitResizeHandle'

type Box = { top: number; bottom: number; left: number; right: number }

// happy-dom has no layout or ResizeObserver: tests set element bounds and report resizes themselves.
const boxes = new Map<Element, Box>()
type ObserverRecord = {
  callback: (entries: { target: Element; contentRect: { width: number; height: number } }[]) => void
  targets: Set<Element>
}
const observers: ObserverRecord[] = []

class FakeResizeObserver {
  private record: ObserverRecord
  constructor(callback: ObserverRecord['callback']) {
    this.record = { callback, targets: new Set() }
    observers.push(this.record)
  }
  observe(target: Element): void {
    this.record.targets.add(target)
  }
  unobserve(target: Element): void {
    this.record.targets.delete(target)
  }
  disconnect(): void {
    this.record.targets.clear()
  }
}

function place(element: Element, box: Box): void {
  boxes.set(element, box)
}

/** Reports `elements`' current sizes to whoever observes them, as the browser would. */
function resized(...elements: Element[]): void {
  act(() => {
    for (const observer of observers) {
      const entries = elements
        .filter((element) => observer.targets.has(element))
        .map((element) => {
          const box = boxes.get(element)
          const width = box ? box.right - box.left : 0
          return { target: element, contentRect: { width, height: box ? box.bottom - box.top : 0 } }
        })
      if (entries.length > 0) {
        observer.callback(entries)
      }
    }
  })
}

/** Whether a press `y` px below the seam's top, inside its reach, lands on a grab segment. */
function grabsAt(handle: Element, y: number): boolean {
  return Array.from(handle.querySelectorAll<HTMLElement>('.tab-group-split-grab')).some(
    (segment) => {
      const top = Number.parseFloat(segment.style.top)
      return y >= top && y < top + Number.parseFloat(segment.style.height)
    }
  )
}

let rowReads = 0

beforeEach(() => {
  rowReads = 0
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.hasAttribute('data-tab-group-strip-id')) {
      rowReads += 1
    }
    const box = boxes.get(this) ?? { top: 0, bottom: 0, left: 0, right: 0 }
    return DOMRect.fromRect({
      x: box.left,
      y: box.top,
      width: box.right - box.left,
      height: box.bottom - box.top
    })
  })
})

afterEach(() => {
  cleanup()
  boxes.clear()
  observers.length = 0
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** Left group | ((upper / lower) | right): the outer seam sits at x=400. */
function renderNestedSplit() {
  const { container } = render(
    <div>
      <div />
      <ResizeHandle
        direction="horizontal"
        gutter
        avoidTabRows
        onResizeStart={() => {}}
        onRatioChange={() => {}}
      />
      <div>
        <div data-group="upper">
          <div data-tab-group-strip-id="upper" />
        </div>
        <div data-group="lower">
          <div data-tab-group-strip-id="lower" />
        </div>
        <div data-group="right">
          <div data-tab-group-strip-id="right" />
        </div>
      </div>
    </div>
  )
  const get = (selector: string): Element => container.querySelector(selector)!
  const dom = {
    handle: get('.tab-group-split-resize-handle'),
    pane: get('.tab-group-split-resize-handle + div'),
    upper: get('[data-group="upper"]'),
    lower: get('[data-group="lower"]'),
    right: get('[data-group="right"]'),
    upperRow: get('[data-tab-group-strip-id="upper"]'),
    lowerRow: get('[data-tab-group-strip-id="lower"]'),
    rightRow: get('[data-tab-group-strip-id="right"]')
  }
  place(dom.handle, { top: 0, bottom: 900, left: 400, right: 401 })
  place(dom.pane, { top: 0, bottom: 900, left: 401, right: 1200 })
  place(dom.upper, { top: 0, bottom: 450, left: 401, right: 700 })
  place(dom.upperRow, { top: 0, bottom: 32, left: 401, right: 700 })
  place(dom.lower, { top: 451, bottom: 900, left: 401, right: 700 })
  place(dom.lowerRow, { top: 451, bottom: 483, left: 401, right: 700 })
  place(dom.right, { top: 0, bottom: 900, left: 701, right: 1200 })
  place(dom.rightRow, { top: 0, bottom: 32, left: 701, right: 1200 })
  resized(dom.handle)
  return dom
}

describe('ResizeHandle tab-row gaps', () => {
  it('follows a row that an inner split moves while it is dragged', () => {
    const dom = renderNestedSplit()
    expect(grabsAt(dom.handle, 465)).toBe(false)

    // Holding the inner divider 120px lower resizes both groups and moves the lower row with it.
    place(dom.upper, { top: 0, bottom: 570, left: 401, right: 700 })
    place(dom.lower, { top: 571, bottom: 900, left: 401, right: 700 })
    place(dom.lowerRow, { top: 571, bottom: 603, left: 401, right: 700 })
    resized(dom.upper, dom.lower)

    expect(grabsAt(dom.handle, 585)).toBe(false)
    expect(grabsAt(dom.handle, 465)).toBe(true)
  })

  it('does not watch groups whose rows sit away from the seam', () => {
    const dom = renderNestedSplit()
    const watched = observers.flatMap((observer) => [...observer.targets])
    expect(watched).toContain(dom.upper)
    expect(watched).toContain(dom.lower)
    expect(watched).not.toContain(dom.right)
  })

  it('does not re-measure rows when an inner split beside them only changes widths', () => {
    const dom = renderNestedSplit()
    resized(dom.upper, dom.lower)
    rowReads = 0

    // Dragging the inner vertical divider narrows the left column and widens the right one.
    place(dom.upper, { top: 0, bottom: 450, left: 401, right: 600 })
    place(dom.lower, { top: 451, bottom: 900, left: 401, right: 600 })
    place(dom.right, { top: 0, bottom: 900, left: 601, right: 1200 })
    resized(dom.upper, dom.lower, dom.right)

    expect(rowReads).toBe(0)
    expect(grabsAt(dom.handle, 465)).toBe(false)
  })

  it('finds rows an outer resize brings into reach without changing group heights', () => {
    const dom = renderNestedSplit()
    // Each observed element's first report always measures, as in the browser.
    resized(dom.pane, dom.upper, dom.lower)

    // Narrowing the pane squeezes the left column to 2px, so the right column's row reaches the seam.
    place(dom.pane, { top: 0, bottom: 900, left: 401, right: 500 })
    place(dom.upper, { top: 0, bottom: 450, left: 401, right: 403 })
    place(dom.lower, { top: 451, bottom: 900, left: 401, right: 403 })
    place(dom.right, { top: 0, bottom: 900, left: 404, right: 500 })
    place(dom.rightRow, { top: 0, bottom: 32, left: 404, right: 500 })
    resized(dom.pane, dom.upper, dom.lower)

    const watched = observers.flatMap((observer) => [...observer.targets])
    expect(watched).toContain(dom.right)
  })
})
