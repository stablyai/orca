// @vitest-environment happy-dom
// Perf contract for #61346: pointermove over the right sidebar must not force synchronous layout
// via getBoundingClientRect() on every mouse movement.

import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useRightSidebarSeamBand } from './right-sidebar-seam-band'

type ObserverRecord = {
  callback: () => void
  targets: Set<Element>
}

const observers: ObserverRecord[] = []

class FakeResizeObserver {
  private record: ObserverRecord
  constructor(callback: () => void) {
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

function triggerResize(target: Element): void {
  act(() => {
    for (const observer of observers) {
      if (observer.targets.has(target)) {
        observer.callback()
      }
    }
  })
}

let seamLeft = 800
let containerRectReads = 0

function SeamBandHarness({
  enabled = true,
  onStartResize
}: {
  enabled?: boolean
  onStartResize: () => void
}): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const handleRef = useRef<HTMLDivElement | null>(null)
  const seamBand = useRightSidebarSeamBand({
    enabled,
    containerRef,
    handleRef,
    startResize: onStartResize
  })
  return (
    <div data-testid="parent">
      <div ref={containerRef} data-testid="container">
        <div data-testid="panel" {...seamBand}>
          <div data-testid="content" />
        </div>
        <div ref={handleRef} data-testid="handle" />
      </div>
    </div>
  )
}

beforeEach(() => {
  seamLeft = 800
  containerRectReads = 0
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.getAttribute('data-testid') === 'container') {
      containerRectReads += 1
      return DOMRect.fromRect({ x: seamLeft, y: 0, width: 320, height: 900 })
    }
    return DOMRect.fromRect({ x: 0, y: 0, width: 0, height: 0 })
  })
})

afterEach(() => {
  cleanup()
  observers.length = 0
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('useRightSidebarSeamBand layout read budget', () => {
  it('reads container bounds at most once across consecutive pointermove events inside the sidebar', () => {
    const startResize = vi.fn()
    const { getByTestId } = render(<SeamBandHarness onStartResize={startResize} />)
    const panel = getByTestId('panel')
    const content = getByTestId('content')
    const handle = getByTestId('handle')

    for (let i = 0; i < 20; i += 1) {
      fireEvent.pointerMove(content, {
        pointerType: 'mouse',
        buttons: 0,
        clientX: 800 + i * 4
      })
    }

    expect(containerRectReads).toBe(1)
    expect(panel.hasAttribute('data-right-sidebar-seam-hover')).toBe(false)
    expect(handle.hasAttribute('data-seam-hover')).toBe(false)

    // Moving back into the 8px seam band still highlights using the cached edge without re-reading layout.
    fireEvent.pointerMove(content, { pointerType: 'mouse', buttons: 0, clientX: 803 })
    expect(containerRectReads).toBe(1)
    expect(panel.hasAttribute('data-right-sidebar-seam-hover')).toBe(true)
    expect(handle.hasAttribute('data-seam-hover')).toBe(true)
  })

  it('refreshes cached seam position on resize and always reads fresh on pointerdown', () => {
    const startResize = vi.fn()
    const { getByTestId } = render(<SeamBandHarness onStartResize={startResize} />)
    const container = getByTestId('container')
    const panel = getByTestId('panel')
    const content = getByTestId('content')

    fireEvent.pointerMove(content, { pointerType: 'mouse', buttons: 0, clientX: 804 })
    expect(containerRectReads).toBe(1)
    expect(panel.hasAttribute('data-right-sidebar-seam-hover')).toBe(true)

    // Sidebar widens and shifts left to 700; ResizeObserver invalidates the cached edge.
    seamLeft = 700
    triggerResize(container)

    fireEvent.pointerMove(content, { pointerType: 'mouse', buttons: 0, clientX: 704 })
    expect(containerRectReads).toBe(2)
    expect(panel.hasAttribute('data-right-sidebar-seam-hover')).toBe(true)

    // Even if layout moved without firing ResizeObserver, pointerdown reads fresh bounds.
    seamLeft = 650
    fireEvent.pointerDown(content, { pointerType: 'mouse', button: 0, clientX: 653 })
    fireEvent.mouseDown(content, { button: 0, clientX: 653 })
    expect(containerRectReads).toBe(3)
    expect(startResize).toHaveBeenCalledTimes(1)
  })
})
