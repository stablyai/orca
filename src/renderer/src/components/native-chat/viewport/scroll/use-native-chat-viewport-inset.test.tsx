// @vitest-environment happy-dom

import { act, cleanup, render } from '@testing-library/react'
import { Virtualizer } from '@tanstack/react-virtual'
import { useRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  NATIVE_CHAT_BOTTOM_THRESHOLD_PX,
  NATIVE_CHAT_FOLLOW_REARM_PX,
  isNearBottom,
  shouldShowJumpToLatest
} from './native-chat-autoscroll'
import {
  NATIVE_CHAT_VIEWPORT_BOTTOM_INSET_VAR,
  NATIVE_CHAT_SCROLLBAR_TRACK_RESERVE_VAR,
  nativeChatReadableViewportHeight,
  nativeChatReadableViewportRect,
  observeNativeChatReadableViewportRect,
  useNativeChatViewportInset
} from './use-native-chat-viewport-inset'
import {
  nativeChatFindGeometry,
  nativeChatFindScrollDelta
} from '../find/native-chat-find-visibility'

class FakeResizeObserver implements ResizeObserver {
  static instances: FakeResizeObserver[] = []
  readonly observed = new Set<Element>()
  disconnected = false
  readonly callback: ResizeObserverCallback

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
    this.disconnected = true
    this.observed.clear()
  }

  trigger(targets: readonly Element[]): void {
    const entries: ResizeObserverEntry[] = targets.map((target) => ({
      target,
      contentRect: target.getBoundingClientRect(),
      borderBoxSize: [],
      contentBoxSize: [],
      devicePixelContentBoxSize: []
    }))
    this.callback(entries, this)
  }

  static reset(): void {
    FakeResizeObserver.instances = []
  }
}

afterEach(() => {
  cleanup()
  FakeResizeObserver.reset()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function setBox(
  element: HTMLElement,
  rect: { top: number; bottom: number; left?: number; right?: number; width?: number }
): void {
  const left = rect.left ?? 0
  const width = rect.width ?? (rect.right !== undefined ? rect.right - left : 800)
  const right = rect.right ?? left + width
  const height = Math.max(0, rect.bottom - rect.top)
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue({
    top: rect.top,
    bottom: rect.bottom,
    left,
    right,
    width,
    height,
    x: left,
    y: rect.top,
    toJSON: () => ({})
  })
  Object.defineProperty(element, 'clientHeight', { configurable: true, value: height })
  Object.defineProperty(element, 'offsetHeight', { configurable: true, value: height })
}

function TestPane({
  enabled = true,
  isVisible = true,
  inDockTranscript = true,
  withDock = true
}: {
  enabled?: boolean
  isVisible?: boolean
  inDockTranscript?: boolean
  withDock?: boolean
}) {
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  useNativeChatViewportInset({ viewportRef, scrollRef, enabled, isVisible })

  const viewport = (
    <div ref={viewportRef} data-native-chat-viewport="">
      <div ref={scrollRef} data-native-chat-scroll="">
        <a href="#hidden-link" data-testid="transcript-link">
          link
        </a>
      </div>
    </div>
  )

  return (
    <div data-native-chat-root="true">
      {inDockTranscript ? <div data-native-chat-dock-transcript="">{viewport}</div> : viewport}
      {withDock ? <div data-native-chat-dock="" /> : null}
    </div>
  )
}

describe('useNativeChatViewportInset', () => {
  it('computes D = max(0, pane.bottom - wrapper.bottom), skips 0x0 boxes, only writes changed integer px, and never observes the extended scroller', () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)

    const { container, rerender } = render(<TestPane enabled isVisible />)
    const pane = container.querySelector<HTMLElement>('[data-native-chat-root]')!
    const dockTranscript = container.querySelector<HTMLElement>(
      '[data-native-chat-dock-transcript]'
    )!
    const viewport = container.querySelector<HTMLElement>('[data-native-chat-viewport]')!
    const scroller = container.querySelector<HTMLElement>('[data-native-chat-scroll]')!
    const dock = container.querySelector<HTMLElement>('[data-native-chat-dock]')!

    const setPropertySpy = vi.spyOn(viewport.style, 'setProperty')

    setBox(pane, { top: 0, bottom: 700, width: 800 })
    setBox(viewport, { top: 0, bottom: 560, width: 800 })
    Object.defineProperty(scroller, 'offsetWidth', { configurable: true, value: 800 })
    Object.defineProperty(scroller, 'clientWidth', { configurable: true, value: 776 })

    const observer = FakeResizeObserver.instances[0]!
    expect(observer.observed.has(pane)).toBe(true)
    expect(observer.observed.has(viewport)).toBe(true)
    expect(observer.observed.has(dockTranscript)).toBe(true)
    expect(observer.observed.has(dock)).toBe(true)
    // Critical invariant: NEVER observe the extended inner scroller to compute D.
    expect(observer.observed.has(scroller)).toBe(false)

    act(() => {
      observer.trigger([pane, viewport])
    })
    expect(viewport.style.getPropertyValue(NATIVE_CHAT_VIEWPORT_BOTTOM_INSET_VAR)).toBe('140px')
    expect(pane.style.getPropertyValue(NATIVE_CHAT_SCROLLBAR_TRACK_RESERVE_VAR)).toBe(
      'max(12px, calc(var(--spacing) * 3))'
    )

    // Repeat identical integer D (140.2 -> rounds to 140): must not rewrite the CSS variable.
    const callsAfterFirst = setPropertySpy.mock.calls.length
    setBox(viewport, { top: 0, bottom: 559.8, width: 800 })
    act(() => {
      observer.trigger([viewport])
    })
    expect(setPropertySpy.mock.calls.length).toBe(callsAfterFirst)

    // A transcript the dock fit collapsed to zero height drops the extension instead of keeping a stale one.
    setBox(pane, { top: 0, bottom: 240, width: 800 })
    setBox(viewport, { top: 40, bottom: 40, width: 800 })
    act(() => {
      observer.trigger([pane, viewport])
    })
    expect(viewport.style.getPropertyValue(NATIVE_CHAT_VIEWPORT_BOTTOM_INSET_VAR)).toBe('0px')
    setBox(pane, { top: 0, bottom: 700, width: 800 })
    setBox(viewport, { top: 0, bottom: 560, width: 800 })
    act(() => {
      observer.trigger([pane, viewport])
    })
    expect(viewport.style.getPropertyValue(NATIVE_CHAT_VIEWPORT_BOTTOM_INSET_VAR)).toBe('140px')

    // Hidden 0x0 box must be skipped without clobbering 140px.
    setBox(pane, { top: 0, bottom: 0, width: 0 })
    setBox(viewport, { top: 0, bottom: 0, width: 0 })
    act(() => {
      observer.trigger([pane, viewport])
    })
    expect(viewport.style.getPropertyValue(NATIVE_CHAT_VIEWPORT_BOTTOM_INSET_VAR)).toBe('140px')

    // Hide disconnects observer while retaining the last measured inset.
    rerender(<TestPane enabled isVisible={false} />)
    expect(observer.disconnected).toBe(true)
    expect(viewport.style.getPropertyValue(NATIVE_CHAT_VIEWPORT_BOTTOM_INSET_VAR)).toBe('140px')

    // Opt-out clears the inset and track reserve.
    rerender(<TestPane enabled={false} isVisible />)
    expect(viewport.style.getPropertyValue(NATIVE_CHAT_VIEWPORT_BOTTOM_INSET_VAR)).toBe('')
    expect(pane.style.getPropertyValue(NATIVE_CHAT_SCROLLBAR_TRACK_RESERVE_VAR)).toBe('')
  })

  it('cancels presses on transcript content hidden under the dock but not on visible content or the scrollbar', () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    const { container } = render(<TestPane enabled isVisible />)
    const viewport = container.querySelector<HTMLElement>('[data-native-chat-viewport]')!
    const scroller = container.querySelector<HTMLElement>('[data-native-chat-scroll]')!
    const link = container.querySelector<HTMLElement>('[data-testid="transcript-link"]')!
    setBox(viewport, { top: 0, bottom: 560, width: 800 })
    // The pane's own capture handler (its context menu) must never see a hidden press.
    const reachedPane: string[] = []
    container
      .querySelector('[data-native-chat-root]')!
      .addEventListener('contextmenu', (event) => reachedPane.push(event.type), true)
    const press = (target: HTMLElement, type: string, clientY: number): boolean =>
      target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientY }))

    for (const type of [
      'pointerdown',
      'click',
      'mousedown',
      'auxclick',
      'dblclick',
      'contextmenu'
    ]) {
      expect(press(link, type, 600)).toBe(false)
      expect(press(link, type, 500)).toBe(true)
    }
    expect(reachedPane).toEqual(['contextmenu'])
    // Text just above the dock (beside the worker chip) is visible, so presses there act; Find
    // treats the chip's band as out of view and scrolls matches clear of it.
    scroller.style.setProperty('--native-chat-worker-chip-room', '26px')
    expect(press(link, 'click', 545)).toBe(true)
    expect(nativeChatReadableViewportRect(scroller).bottom).toBe(534)
    scroller.style.removeProperty('--native-chat-worker-chip-room')
    // A hidden pointerdown is cancelled but still bubbles to document outside-dismiss listeners.
    const reachedDocument: boolean[] = []
    const onDocumentPointerDown = (event: Event): void => {
      reachedDocument.push(event.defaultPrevented)
    }
    document.addEventListener('pointerdown', onDocumentPointerDown)
    press(link, 'pointerdown', 600)
    document.removeEventListener('pointerdown', onDocumentPointerDown)
    expect(reachedDocument).toEqual([true])
    // Hidden mousedown/click are stopped at the transcript; outside listeners get a plain one instead.
    const documentPresses: string[] = []
    const onDocumentPress = (event: Event): void => {
      documentPresses.push(`${event.type}:${event.target === document.documentElement}`)
    }
    document.addEventListener('mousedown', onDocumentPress)
    document.addEventListener('click', onDocumentPress)
    press(link, 'mousedown', 600)
    press(link, 'click', 600)
    document.removeEventListener('mousedown', onDocumentPress)
    document.removeEventListener('click', onDocumentPress)
    expect(documentPresses).toEqual(['mousedown:true', 'click:true'])
    // The scroller's own presses (its scrollbar) still work under the dock.
    expect(press(scroller, 'mousedown', 600)).toBe(true)
  })

  it('stays isolated outside NativeChatDockTranscript (e.g. standalone list or subagent sheet)', () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)

    const { container } = render(<TestPane enabled isVisible inDockTranscript={false} />)
    const viewport = container.querySelector<HTMLElement>('[data-native-chat-viewport]')!
    expect(FakeResizeObserver.instances).toHaveLength(0)
    expect(viewport.style.getPropertyValue(NATIVE_CHAT_VIEWPORT_BOTTOM_INSET_VAR)).toBe('')
  })

  it('does not clobber the main pane track reserve when a nested disabled viewport (subagent sheet) mounts and unmounts', () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)

    function SubagentSheetViewport() {
      const viewportRef = useRef<HTMLDivElement | null>(null)
      const scrollRef = useRef<HTMLDivElement | null>(null)
      useNativeChatViewportInset({ viewportRef, scrollRef, enabled: false, isVisible: true })
      return (
        <div ref={viewportRef}>
          <div ref={scrollRef} data-native-chat-scroll="" />
        </div>
      )
    }

    function PaneWithOptionalSheet({ showSheet }: { showSheet: boolean }) {
      const viewportRef = useRef<HTMLDivElement | null>(null)
      const scrollRef = useRef<HTMLDivElement | null>(null)
      useNativeChatViewportInset({ viewportRef, scrollRef, enabled: true, isVisible: true })
      return (
        <div data-native-chat-root="true">
          <div data-native-chat-dock-transcript="">
            <div ref={viewportRef} data-native-chat-viewport="">
              <div ref={scrollRef} data-native-chat-scroll="" />
            </div>
          </div>
          <div data-native-chat-dock="" />
          {showSheet ? <SubagentSheetViewport /> : null}
        </div>
      )
    }

    const { container, rerender } = render(<PaneWithOptionalSheet showSheet={false} />)
    const pane = container.querySelector<HTMLElement>('[data-native-chat-root]')!
    const viewport = container.querySelector<HTMLElement>('[data-native-chat-viewport]')!
    const scroller = container.querySelector<HTMLElement>('[data-native-chat-scroll]')!

    setBox(pane, { top: 0, bottom: 700, width: 800 })
    setBox(viewport, { top: 0, bottom: 560, width: 800 })
    Object.defineProperty(scroller, 'offsetWidth', { configurable: true, value: 800 })
    Object.defineProperty(scroller, 'clientWidth', { configurable: true, value: 776 })

    const observer = FakeResizeObserver.instances[0]!
    act(() => {
      observer.trigger([pane, viewport])
    })
    expect(pane.style.getPropertyValue(NATIVE_CHAT_SCROLLBAR_TRACK_RESERVE_VAR)).toBe(
      'max(12px, calc(var(--spacing) * 3))'
    )

    // Mounting and unmounting a disabled subagent sheet inside the same pane must leave track reserve intact.
    rerender(<PaneWithOptionalSheet showSheet />)
    expect(pane.style.getPropertyValue(NATIVE_CHAT_SCROLLBAR_TRACK_RESERVE_VAR)).toBe(
      'max(12px, calc(var(--spacing) * 3))'
    )
    rerender(<PaneWithOptionalSheet showSheet={false} />)
    expect(pane.style.getPropertyValue(NATIVE_CHAT_SCROLLBAR_TRACK_RESERVE_VAR)).toBe(
      'max(12px, calc(var(--spacing) * 3))'
    )
  })

  it('batches all layout reads before any style.setProperty writes and skips redundant writes on re-show', () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)

    const { container, rerender } = render(<TestPane enabled isVisible />)
    const pane = container.querySelector<HTMLElement>('[data-native-chat-root]')!
    const viewport = container.querySelector<HTMLElement>('[data-native-chat-viewport]')!
    const scroller = container.querySelector<HTMLElement>('[data-native-chat-scroll]')!

    const events: string[] = []
    setBox(pane, { top: 0, bottom: 700, width: 800 })
    setBox(viewport, { top: 0, bottom: 560, width: 800 })
    Object.defineProperty(scroller, 'offsetWidth', {
      configurable: true,
      get: () => {
        events.push('read:offsetWidth')
        return 800
      }
    })
    Object.defineProperty(scroller, 'clientWidth', {
      configurable: true,
      get: () => {
        events.push('read:clientWidth')
        return 776
      }
    })
    const originalViewportSet = viewport.style.setProperty.bind(viewport.style)
    vi.spyOn(viewport.style, 'setProperty').mockImplementation((name, value) => {
      events.push(`write:viewport:${name}`)
      originalViewportSet(name, value)
    })
    const originalPaneSet = pane.style.setProperty.bind(pane.style)
    vi.spyOn(pane.style, 'setProperty').mockImplementation((name, value) => {
      events.push(`write:pane:${name}`)
      originalPaneSet(name, value)
    })

    const observer = FakeResizeObserver.instances[0]!
    act(() => {
      observer.trigger([pane, viewport])
    })

    const firstWriteIndex = events.findIndex((entry) => entry.startsWith('write:'))
    const lastReadIndex = events.findLastIndex((entry) => entry.startsWith('read:'))
    expect(firstWriteIndex).toBeGreaterThan(-1)
    expect(lastReadIndex).toBeGreaterThan(-1)
    expect(lastReadIndex).toBeLessThan(firstWriteIndex)

    // Hiding and re-showing with unchanged geometry must perform zero redundant style writes.
    events.length = 0
    rerender(<TestPane enabled isVisible={false} />)
    rerender(<TestPane enabled isVisible />)
    expect(events.filter((entry) => entry.startsWith('write:'))).toEqual([])
  })
})

describe('full-height scrollbar geometry invariants', () => {
  it('preserves maxScroll, 48px Jump-to-latest threshold, and 4px rearm band under +D extension', () => {
    const H = 500
    const C = 1600
    const D = 140

    const baselineMaxScroll = Math.max(0, C - H)
    const extendedMaxScroll = Math.max(0, C + D - (H + D))
    expect(extendedMaxScroll).toBe(baselineMaxScroll)

    // 48px detached: Jump stays hidden; 49px detached: Jump shows.
    expect(
      shouldShowJumpToLatest(false, {
        scrollTop: extendedMaxScroll - NATIVE_CHAT_BOTTOM_THRESHOLD_PX,
        scrollHeight: C + D,
        clientHeight: H + D
      })
    ).toBe(false)
    expect(
      shouldShowJumpToLatest(false, {
        scrollTop: extendedMaxScroll - (NATIVE_CHAT_BOTTOM_THRESHOLD_PX + 1),
        scrollHeight: C + D,
        clientHeight: H + D
      })
    ).toBe(true)

    // 4px rearm band unchanged.
    expect(
      isNearBottom(
        {
          scrollTop: extendedMaxScroll - NATIVE_CHAT_FOLLOW_REARM_PX,
          scrollHeight: C + D,
          clientHeight: H + D
        },
        NATIVE_CHAT_FOLLOW_REARM_PX
      )
    ).toBe(true)
    expect(
      isNearBottom(
        {
          scrollTop: extendedMaxScroll - (NATIVE_CHAT_FOLLOW_REARM_PX + 1),
          scrollHeight: C + D,
          clientHeight: H + D
        },
        NATIVE_CHAT_FOLLOW_REARM_PX
      )
    ).toBe(false)
  })

  it('reports readable wrapper height H to virtualizer observeElementRect and readable helpers, falling back for non-opted-in scrollers', () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)

    const wrapper = document.createElement('div')
    wrapper.setAttribute('data-native-chat-viewport', '')
    const scroller = document.createElement('div')
    scroller.setAttribute('data-native-chat-scroll', '')
    wrapper.appendChild(scroller)

    setBox(wrapper, { top: 0, bottom: 500, width: 800 })
    setBox(scroller, { top: 0, bottom: 640, width: 800 })
    Object.defineProperty(scroller, 'clientWidth', { configurable: true, value: 776 })

    expect(nativeChatReadableViewportHeight(scroller)).toBe(500)
    expect(nativeChatReadableViewportRect(scroller).bottom).toBe(500)

    const reported: { width: number; height: number }[] = []
    const virtualizer = new Virtualizer<HTMLDivElement, Element>({
      count: 0,
      getScrollElement: () => scroller,
      estimateSize: () => 48,
      scrollToFn: () => {},
      observeElementRect: () => {},
      observeElementOffset: () => {},
      useAnimationFrameWithResizeObserver: false
    })
    virtualizer._willUpdate()
    const cleanupObserver = observeNativeChatReadableViewportRect(virtualizer, (rect) =>
      reported.push(rect)
    )
    expect(reported).toEqual([{ width: 776, height: 500 }])

    // Standalone scroller without [data-native-chat-viewport] parent falls back to its own clientHeight.
    const standalone = document.createElement('div')
    setBox(standalone, { top: 0, bottom: 420, width: 600 })
    expect(nativeChatReadableViewportHeight(standalone)).toBe(420)
    expect(nativeChatReadableViewportRect(standalone).bottom).toBe(420)

    cleanupObserver?.()
  })

  it('treats Find-in-chat matches behind the dock as out of view and centers them in the readable rectangle', () => {
    const wrapper = document.createElement('div')
    wrapper.setAttribute('data-native-chat-viewport', '')
    const scroller = document.createElement('div')
    scroller.setAttribute('data-native-chat-scroll', '')
    const textNode = document.createTextNode('needle')
    const p = document.createElement('p')
    p.appendChild(textNode)
    scroller.appendChild(p)
    wrapper.appendChild(scroller)
    document.body.appendChild(wrapper)

    // Readable wrapper ends at y=500; extended scroller reaches y=640 behind the dock.
    setBox(wrapper, { top: 0, bottom: 500, left: 0, right: 800 })
    setBox(scroller, { top: 0, bottom: 640, left: 0, right: 800 })

    const range = document.createRange()
    range.selectNodeContents(textNode)
    // Match sits at y=540..560 (inside extended scroller 0..640, but hidden behind the dock below 500).
    vi.spyOn(range, 'getBoundingClientRect').mockReturnValue({
      top: 540,
      bottom: 560,
      left: 100,
      right: 160,
      width: 60,
      height: 20,
      x: 100,
      y: 540,
      toJSON: () => ({})
    })

    const geometry = nativeChatFindGeometry(scroller)
    expect(geometry.inView(range, null)).toBe(false)

    // Centering delta against readable viewport (0..500 -> center 250) moves +300px (match center 550 - 250).
    const delta = nativeChatFindScrollDelta(
      range.getBoundingClientRect(),
      nativeChatReadableViewportRect(scroller),
      null
    )
    expect(delta).toBe(300)

    wrapper.remove()
  })
})
