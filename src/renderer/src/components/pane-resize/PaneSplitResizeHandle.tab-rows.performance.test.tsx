// @vitest-environment happy-dom
// Perf contract for #58942 (STA-16737): an outer seam watches only the tab groups whose rows reach it, and an
// inner split that only changes widths does not re-measure its rows.

import { act, cleanup, fireEvent, render } from '@testing-library/react'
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
let containerReads = 0

beforeEach(() => {
  rowReads = 0
  containerReads = 0
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.hasAttribute('data-tab-group-strip-id')) {
      rowReads += 1
    }
    if (this.hasAttribute('data-split-container')) {
      containerReads += 1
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
        ratio={0.5}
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
})

function stubAnimationFrames() {
  let nextId = 1
  const pending = new Map<number, FrameRequestCallback>()
  const allScheduled: FrameRequestCallback[] = []
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    const id = nextId
    nextId += 1
    pending.set(id, callback)
    allScheduled.push(callback)
    return id
  })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
    pending.delete(id)
  })
  const flushNextFrame = (): void => {
    const callbacks = [...pending.values()]
    pending.clear()
    for (const callback of callbacks) {
      callback(16)
    }
  }
  const runStaleCallbacks = (): void => {
    for (const callback of allScheduled) {
      callback(32)
    }
  }
  return { pending, flushNextFrame, runStaleCallbacks }
}

function ariaWriteCount(spy: { mock: { calls: readonly (readonly unknown[])[] } }): number {
  let count = 0
  for (const [name] of spy.mock.calls) {
    if (name === 'aria-valuenow' || name === 'aria-valuetext') {
      count += 1
    }
  }
  return count
}

function renderDraggableSplit(options?: { onRatioChange?: (ratio: number) => boolean | void }) {
  const onRatioChange = options?.onRatioChange ? vi.fn(options.onRatioChange) : vi.fn()
  const rendered = render(
    <div data-split-container="">
      <div data-pane="first" style={{ flex: '0.5 1 0%' }} />
      <ResizeHandle
        direction="horizontal"
        ratio={0.5}
        gutter
        onResizeStart={vi.fn()}
        onRatioChange={onRatioChange}
      />
      <div data-pane="second" style={{ flex: '0.5 1 0%' }} />
    </div>
  )
  const get = (selector: string): HTMLElement => {
    const element = rendered.container.querySelector(selector)
    if (!(element instanceof HTMLElement)) {
      throw new Error(`Missing element: ${selector}`)
    }
    return element
  }
  const dom = {
    container: get('[data-split-container]'),
    firstPane: get('[data-pane="first"]'),
    handle: get('.tab-group-split-resize-handle'),
    secondPane: get('[data-pane="second"]'),
    onRatioChange,
    unmount: rendered.unmount
  }
  place(dom.container, { top: 0, bottom: 800, left: 0, right: 1001 })
  place(dom.firstPane, { top: 0, bottom: 800, left: 0, right: 500 })
  place(dom.handle, { top: 0, bottom: 800, left: 500, right: 501 })
  place(dom.secondPane, { top: 0, bottom: 800, left: 501, right: 1001 })
  return dom
}

function dispatchWindowPointer(
  type: 'pointermove' | 'pointerup' | 'pointercancel',
  clientX: number,
  buttons: number
): void {
  window.dispatchEvent(new PointerEvent(type, { pointerId: 1, clientX, buttons }))
}

// Perf contract for STA-42500: pointermove bursts coalesce to one animation frame, skip unchanged ARIA writes,
// and flush or cancel cleanly on pointerup and unmount.
describe('ResizeHandle pointer drag frame coalescing', () => {
  it('coalesces intra-frame pointermove bursts to one layout read and ARIA update', () => {
    const frames = stubAnimationFrames()
    const dom = renderDraggableSplit()
    const setAttributeSpy = vi.spyOn(dom.handle, 'setAttribute')

    fireEvent.pointerDown(dom.handle, { pointerId: 1, clientX: 500, buttons: 1 })
    containerReads = 0
    setAttributeSpy.mockClear()

    for (let x = 525; x <= 750; x += 25) {
      dispatchWindowPointer('pointermove', x, 1)
    }

    expect(frames.pending.size).toBe(1)
    expect(containerReads).toBe(0)
    expect(ariaWriteCount(setAttributeSpy)).toBe(0)
    expect(dom.firstPane.style.flexGrow).toBe('0.5')

    frames.flushNextFrame()

    expect(containerReads).toBe(1)
    expect(ariaWriteCount(setAttributeSpy)).toBe(2)
    expect(dom.handle.getAttribute('aria-valuenow')).toBe('75')
    expect(dom.handle.getAttribute('aria-valuetext')).toBe('75%')
    expect(dom.firstPane.style.flexGrow).toBe('0.75')
    expect(dom.secondPane.style.flexGrow).toBe('0.25')

    act(() => {
      dispatchWindowPointer('pointerup', 750, 0)
    })

    expect(ariaWriteCount(setAttributeSpy)).toBe(2)
    expect(dom.onRatioChange).toHaveBeenCalledTimes(1)
    expect(dom.onRatioChange).toHaveBeenCalledWith(0.75)
  })

  it('skips redundant ARIA writes when the rounded percent does not change', () => {
    const frames = stubAnimationFrames()
    const dom = renderDraggableSplit()
    const setAttributeSpy = vi.spyOn(dom.handle, 'setAttribute')

    fireEvent.pointerDown(dom.handle, { pointerId: 1, clientX: 500, buttons: 1 })
    setAttributeSpy.mockClear()

    for (const x of [501, 502, 503]) {
      dispatchWindowPointer('pointermove', x, 1)
      frames.flushNextFrame()
    }

    expect(dom.firstPane.style.flexGrow).toBe('0.503')
    expect(dom.handle.getAttribute('aria-valuenow')).toBe('50')
    expect(ariaWriteCount(setAttributeSpy)).toBe(0)

    dispatchWindowPointer('pointermove', 510, 1)
    frames.flushNextFrame()
    expect(ariaWriteCount(setAttributeSpy)).toBe(2)
    expect(dom.handle.getAttribute('aria-valuenow')).toBe('51')
    expect(dom.handle.getAttribute('aria-valuetext')).toBe('51%')

    dispatchWindowPointer('pointermove', 900, 1)
    frames.flushNextFrame()
    dispatchWindowPointer('pointermove', 940, 1)
    frames.flushNextFrame()

    expect(ariaWriteCount(setAttributeSpy)).toBe(4)
    expect(dom.firstPane.style.flexGrow).toBe('0.85')
    expect(dom.handle.getAttribute('aria-valuenow')).toBe('85')

    // A mid-drag overwrite by React or an ancestor update is repaired on the next frame.
    dom.handle.setAttribute('aria-valuenow', '50')
    setAttributeSpy.mockClear()
    dispatchWindowPointer('pointermove', 940, 1)
    frames.flushNextFrame()
    expect(ariaWriteCount(setAttributeSpy)).toBe(1)
    expect(dom.handle.getAttribute('aria-valuenow')).toBe('85')

    act(() => {
      dispatchWindowPointer('pointerup', 940, 0)
    })
    expect(dom.onRatioChange).toHaveBeenCalledWith(0.85)
  })

  it('flushes the release position and cancels the pending frame on fast pointerup', () => {
    const frames = stubAnimationFrames()
    const dom = renderDraggableSplit()

    fireEvent.pointerDown(dom.handle, { pointerId: 1, clientX: 500, buttons: 1 })
    dispatchWindowPointer('pointermove', 600, 1)
    expect(frames.pending.size).toBe(1)

    act(() => {
      dispatchWindowPointer('pointerup', 750, 0)
    })

    expect(frames.pending.size).toBe(0)
    expect(dom.firstPane.style.flexGrow).toBe('0.75')
    expect(dom.secondPane.style.flexGrow).toBe('0.25')
    expect(dom.handle.getAttribute('aria-valuenow')).toBe('75')
    expect(dom.handle.getAttribute('aria-valuetext')).toBe('75%')
    expect(dom.onRatioChange).toHaveBeenCalledTimes(1)
    expect(dom.onRatioChange).toHaveBeenCalledWith(0.75)

    containerReads = 0
    frames.runStaleCallbacks()
    expect(containerReads).toBe(0)
    expect(dom.firstPane.style.flexGrow).toBe('0.75')
  })

  it('restores rendered styles and leaves no pending frame when a fast drag is refused', () => {
    const frames = stubAnimationFrames()
    const onRatioChange = vi.fn(() => false)
    const dom = renderDraggableSplit({ onRatioChange })

    fireEvent.pointerDown(dom.handle, { pointerId: 1, clientX: 500, buttons: 1 })
    dispatchWindowPointer('pointermove', 600, 1)

    act(() => {
      dispatchWindowPointer('pointerup', 750, 0)
    })

    expect(frames.pending.size).toBe(0)
    expect(onRatioChange).toHaveBeenCalledWith(0.75)
    expect(dom.firstPane.style.flexGrow).toBe('0.5')
    expect(dom.secondPane.style.flexGrow).toBe('0.5')
    expect(dom.handle.getAttribute('aria-valuenow')).toBe('50')
    expect(dom.handle.getAttribute('aria-valuetext')).toBe('50%')

    frames.runStaleCallbacks()
    expect(dom.firstPane.style.flexGrow).toBe('0.5')
    expect(dom.handle.getAttribute('aria-valuenow')).toBe('50')
  })

  it('cancels the pending frame and flushes the queued position on pointercancel', () => {
    const frames = stubAnimationFrames()
    const dom = renderDraggableSplit()
    const setAttributeSpy = vi.spyOn(dom.handle, 'setAttribute')

    fireEvent.pointerDown(dom.handle, { pointerId: 1, clientX: 500, buttons: 1 })
    dispatchWindowPointer('pointermove', 750, 1)
    expect(frames.pending.size).toBe(1)

    act(() => {
      dispatchWindowPointer('pointercancel', 750, 0)
    })

    expect(frames.pending.size).toBe(0)
    expect(dom.firstPane.style.flexGrow).toBe('0.75')
    expect(dom.handle.getAttribute('aria-valuenow')).toBe('75')
    expect(dom.onRatioChange).toHaveBeenCalledWith(0.75)

    containerReads = 0
    setAttributeSpy.mockClear()
    frames.runStaleCallbacks()
    expect(containerReads).toBe(0)
    expect(ariaWriteCount(setAttributeSpy)).toBe(0)
    expect(dom.onRatioChange).toHaveBeenCalledTimes(1)
  })

  it('cancels pending animation frames on unmount without post-unmount layout writes', () => {
    const frames = stubAnimationFrames()
    const dom = renderDraggableSplit()
    const setAttributeSpy = vi.spyOn(dom.handle, 'setAttribute')

    fireEvent.pointerDown(dom.handle, { pointerId: 1, clientX: 500, buttons: 1 })
    containerReads = 0
    setAttributeSpy.mockClear()
    dispatchWindowPointer('pointermove', 750, 1)
    expect(frames.pending.size).toBe(1)

    dom.unmount()

    expect(frames.pending.size).toBe(0)
    expect(containerReads).toBe(0)
    expect(ariaWriteCount(setAttributeSpy)).toBe(0)
    expect(dom.onRatioChange).not.toHaveBeenCalled()

    frames.runStaleCallbacks()
    expect(containerReads).toBe(0)
    expect(ariaWriteCount(setAttributeSpy)).toBe(0)
    expect(dom.firstPane.style.flexGrow).toBe('0.5')
    expect(dom.onRatioChange).not.toHaveBeenCalled()
  })
})
