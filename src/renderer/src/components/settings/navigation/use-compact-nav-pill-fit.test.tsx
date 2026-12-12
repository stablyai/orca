// @vitest-environment happy-dom

import { useRef } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCompactNavPillFit } from './use-compact-nav-pill-fit'

// happy-dom has no layout. A row's pill wraps below its label exactly when the row's items are too wide:
// a fork icon or the active (bolder) weight pushes it over; the test row is sized so one of them is enough.
function rowWraps(row: HTMLElement): boolean {
  const bold = row.getAttribute('data-current') === 'true'
  const fork = row.querySelector('[data-test-fork]') !== null
  return bold || fork || row.hasAttribute('data-test-tight')
}

let observers: FakeResizeObserver[] = []
class FakeResizeObserver implements ResizeObserver {
  readonly observed = new Set<Element>()
  constructor(private readonly callback: ResizeObserverCallback) {
    observers.push(this)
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
  /** What the browser does after layout when `changed` changed size: it reports only observed boxes. */
  resize(changed: Element): void {
    if (this.observed.has(changed)) {
      this.callback([], this)
    }
  }
}

beforeEach(() => {
  observers = []
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    const row = this.closest<HTMLElement>('[data-settings-nav-row]')
    // Label line 0–20; a pill on that line starts at 4, a wrapped one at 28. A marked pill is measured only
    // after its mark is cleared, so its natural place is what counts.
    const top = this.hasAttribute('data-nav-pill') && row && rowWraps(row) ? 28 : 4
    return DOMRect.fromRect({
      x: 0,
      y: top,
      width: 10,
      height: this.hasAttribute('data-nav-label') ? 16 : 12
    })
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function Drawer({
  active,
  fork,
  compact = true
}: {
  active: boolean
  fork: boolean
  compact?: boolean
}): React.JSX.Element {
  const listRef = useRef<HTMLDivElement>(null)
  useCompactNavPillFit(listRef, compact)
  return (
    <div ref={listRef}>
      <button data-settings-nav-row="" data-current={active ? 'true' : undefined}>
        <svg data-test-icon="" />
        <span data-nav-label="">acme-widgets</span>
        {fork ? <span data-test-fork="">fork</span> : null}
        <span data-nav-pill="">SSH</span>
      </button>
      <button data-settings-nav-row="">
        <span data-nav-label="">Agents</span>
      </button>
    </div>
  )
}

const pill = (): HTMLElement => document.querySelector<HTMLElement>('[data-nav-pill]')!
const marked = (): boolean => pill().hasAttribute('data-pill-wrapped')
const flushMutations = (): Promise<void> => act(() => Promise.resolve())

describe('useCompactNavPillFit', () => {
  it('marks a pill that wraps on entry and observes rows and line items, never the pill', () => {
    render(<Drawer active fork={false} />)
    expect(marked()).toBe(true)
    const observed = observers[0].observed
    expect(observed.has(document.querySelector('[data-nav-label]')!)).toBe(true)
    expect(observed.has(document.querySelector('[data-settings-nav-row]')!)).toBe(true)
    expect(observed.has(pill())).toBe(false)
  })

  it('clears a stale mark when the active weight goes away (wrap to fit, row key and list size unchanged)', () => {
    const { rerender } = render(<Drawer active fork={false} />)
    expect(marked()).toBe(true)
    rerender(<Drawer active={false} fork={false} />)
    // The label narrows with the lighter weight (the list keeps its size); ResizeObserver reports it before paint.
    act(() => observers[0].resize(document.querySelector('[data-nav-label]')!))
    expect(marked()).toBe(false)
  })

  it('marks a pill when the active weight pushes it over (fit to wrap)', () => {
    const { rerender } = render(<Drawer active={false} fork={false} />)
    expect(marked()).toBe(false)
    rerender(<Drawer active fork={false} />)
    act(() => observers[0].resize(document.querySelector('[data-nav-label]')!))
    expect(marked()).toBe(true)
  })

  it('re-measures and observes a fork icon that mounts or unmounts later, with no resize at all', async () => {
    const { rerender } = render(<Drawer active={false} fork={false} />)
    expect(marked()).toBe(false)
    rerender(<Drawer active={false} fork />)
    await flushMutations()
    expect(marked()).toBe(true)
    expect(observers[0].observed.has(document.querySelector('[data-test-fork]')!)).toBe(true)
    rerender(<Drawer active={false} fork={false} />)
    await flushMutations()
    expect(marked()).toBe(false)
  })

  it('re-measures after a web font loads', () => {
    const fonts = new EventTarget()
    const previous = Object.getOwnPropertyDescriptor(document, 'fonts')
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: fonts
    })
    render(<Drawer active={false} fork={false} />)
    document.querySelector('[data-settings-nav-row]')!.setAttribute('data-test-tight', '')
    act(() => {
      fonts.dispatchEvent(new Event('loadingdone'))
    })
    expect(marked()).toBe(true)
    cleanup()
    if (previous) {
      Object.defineProperty(document, 'fonts', previous)
    } else {
      Reflect.deleteProperty(document, 'fonts')
    }
  })

  it('does nothing outside compact and clears its marks when compact ends', () => {
    const { rerender } = render(<Drawer active fork={false} />)
    expect(marked()).toBe(true)
    rerender(<Drawer active fork={false} compact={false} />)
    expect(marked()).toBe(false)
    expect(observers[0].observed.size).toBe(0)
  })
})
