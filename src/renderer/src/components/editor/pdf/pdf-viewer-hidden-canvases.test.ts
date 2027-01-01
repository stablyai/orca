// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EventBus } from 'pdfjs-dist/web/pdf_viewer.mjs'
import {
  attachPdfViewerViewportLifecycle,
  type CanvasTrackingPdfViewer
} from './pdf-viewer-hidden-canvases'

vi.mock('pdfjs-dist/web/pdf_viewer.mjs', () => ({
  PDFViewer: class {}
}))

class FakeResizeObserver implements ResizeObserver {
  static instances: FakeResizeObserver[] = []
  private readonly callback: ResizeObserverCallback
  readonly observed = new Set<Element>()

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback
    FakeResizeObserver.instances.push(this)
  }

  observe(target: Element): void {
    this.observed.add(target)
  }

  unobserve(target: Element): void {
    this.observed.delete(target)
  }

  disconnect(): void {
    this.observed.clear()
  }

  trigger(): void {
    if (this.observed.size > 0) {
      this.callback([], this)
    }
  }
}

function createHarness() {
  let width = 600
  let height = 800
  let scaleValue = '3.8'
  let cancelled = false

  const container = document.createElement('div')
  Object.defineProperty(container, 'clientWidth', { configurable: true, get: () => width })
  Object.defineProperty(container, 'clientHeight', { configurable: true, get: () => height })

  const scaleAssignments: string[] = []
  const update = vi.fn<() => void>()
  const viewerStub = {
    pagesCount: 3,
    visiblePageIds: new Set([1]),
    get currentScaleValue(): string {
      return scaleValue
    },
    set currentScaleValue(next: string) {
      scaleValue = next
      scaleAssignments.push(next)
    },
    getPageView: () => undefined,
    update
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attachPdfViewerViewportLifecycle only accesses these viewer members.
  const viewer = viewerStub as unknown as CanvasTrackingPdfViewer

  const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
  const eventBusStub = {
    on: (name: string, listener: (...args: unknown[]) => void) => {
      let entries = listeners.get(name)
      if (!entries) {
        entries = new Set()
        listeners.set(name, entries)
      }
      entries.add(listener)
    },
    off: (name: string, listener: (...args: unknown[]) => void) => {
      listeners.get(name)?.delete(listener)
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attachPdfViewerViewportLifecycle only calls on and off on eventBus.
  const eventBus = eventBusStub as unknown as InstanceType<typeof EventBus>

  const abortController = new AbortController()
  const lifecycle = attachPdfViewerViewportLifecycle({
    container,
    viewer,
    eventBus,
    signal: abortController.signal,
    isCancelled: () => cancelled
  })
  const observer = FakeResizeObserver.instances.at(-1)
  if (!observer) {
    throw new Error('Expected attachPdfViewerViewportLifecycle to construct a ResizeObserver')
  }

  return {
    resize: (nextWidth: number, nextHeight: number) => {
      width = nextWidth
      height = nextHeight
      observer.trigger()
    },
    setSize: (nextWidth: number, nextHeight: number) => {
      width = nextWidth
      height = nextHeight
    },
    rememberVisibleScroll: () => lifecycle.rememberVisibleScroll(),
    dispose: () => {
      cancelled = true
      lifecycle.dispose()
      abortController.abort()
    },
    observer,
    update,
    scaleAssignments,
    setScaleValue: (value: string) => {
      scaleValue = value
    },
    listenerCount: () => {
      let total = 0
      for (const entries of listeners.values()) {
        total += entries.size
      }
      return total
    }
  }
}

describe('attachPdfViewerViewportLifecycle resize redraws', () => {
  beforeEach(() => {
    FakeResizeObserver.instances = []
    vi.useFakeTimers()
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('redraws zoomed panes after widening or growing and skips unchanged sizes', () => {
    const harness = createHarness()

    harness.resize(600, 800)
    vi.advanceTimersByTime(300)
    expect(harness.update).toHaveBeenCalledTimes(0)

    harness.resize(900, 800)
    vi.advanceTimersByTime(149)
    expect(harness.update).toHaveBeenCalledTimes(0)
    vi.advanceTimersByTime(1)
    expect(harness.update).toHaveBeenCalledTimes(1)
    expect(harness.scaleAssignments).toEqual([])

    harness.resize(900, 800)
    vi.advanceTimersByTime(300)
    expect(harness.update).toHaveBeenCalledTimes(1)

    harness.resize(900, 1100)
    vi.advanceTimersByTime(150)
    expect(harness.update).toHaveBeenCalledTimes(2)

    // Scrollbar appearance between resizes updates the baseline so widening back redraws.
    harness.setSize(885, 1100)
    harness.rememberVisibleScroll()
    harness.resize(900, 1100)
    vi.advanceTimersByTime(150)
    expect(harness.update).toHaveBeenCalledTimes(3)

    // In page-width mode, updateviewarea firing before ResizeObserver must not skip the refit.
    harness.setScaleValue('page-width')
    harness.setSize(1050, 1100)
    harness.rememberVisibleScroll()
    harness.resize(1050, 1100)
    vi.advanceTimersByTime(150)
    expect(harness.scaleAssignments).toEqual(['page-width'])
    expect(harness.update).toHaveBeenCalledTimes(4)

    harness.dispose()
  })

  it('coalesces rapid drag-resize events and cancels when returning to the prior size', () => {
    const harness = createHarness()

    for (let step = 1; step <= 12; step += 1) {
      harness.resize(600 + step * 25, 800)
      vi.advanceTimersByTime(20)
    }
    expect(harness.update).toHaveBeenCalledTimes(0)

    vi.advanceTimersByTime(129)
    expect(harness.update).toHaveBeenCalledTimes(0)
    vi.advanceTimersByTime(1)
    expect(harness.update).toHaveBeenCalledTimes(1)

    harness.resize(750, 800)
    vi.advanceTimersByTime(50)
    harness.resize(900, 800)
    vi.advanceTimersByTime(300)
    expect(harness.update).toHaveBeenCalledTimes(1)

    harness.dispose()
  })

  it('cancels pending resize redraws and cleans up observers on dispose', () => {
    const harness = createHarness()

    harness.resize(900, 800)
    vi.advanceTimersByTime(50)
    harness.dispose()

    expect(harness.observer.observed.size).toBe(0)
    expect(harness.listenerCount()).toBe(0)
    vi.advanceTimersByTime(500)
    expect(harness.update).toHaveBeenCalledTimes(0)
  })

  it('skips zero-size panes without thrashing and preserves pending resizes across hides', () => {
    const harness = createHarness()

    harness.resize(0, 0)
    vi.advanceTimersByTime(500)
    harness.resize(0, 800)
    vi.advanceTimersByTime(500)
    harness.resize(600, 0)
    vi.advanceTimersByTime(500)
    expect(harness.update).toHaveBeenCalledTimes(0)

    harness.resize(600, 800)
    vi.advanceTimersByTime(300)
    expect(harness.update).toHaveBeenCalledTimes(0)

    // Hiding mid-debounce cancels the timer but still redraws on return at the wider size.
    harness.resize(900, 800)
    vi.advanceTimersByTime(50)
    harness.resize(0, 0)
    vi.advanceTimersByTime(500)
    expect(harness.update).toHaveBeenCalledTimes(0)

    harness.resize(900, 800)
    vi.advanceTimersByTime(150)
    expect(harness.update).toHaveBeenCalledTimes(1)

    // After hidden canvas release in page-width mode, returning wider restores and refits width.
    harness.setScaleValue('page-width')
    harness.resize(0, 0)
    vi.advanceTimersByTime(2_100)
    harness.resize(1100, 800)
    expect(harness.update).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(150)
    expect(harness.scaleAssignments).toEqual(['page-width'])
    expect(harness.update).toHaveBeenCalledTimes(3)

    harness.dispose()
  })
})
