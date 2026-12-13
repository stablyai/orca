// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { useEffect, useRef } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { NativeChatTranscriptScroll } from './native-chat-transcript-scroll-types'
import { useNativeChatTranscriptScroll } from './use-native-chat-transcript-scroll'

const NOOP = (): void => {}
const RETURN_FALSE = (): boolean => false

function setGeometry(
  element: HTMLElement,
  geometry: { scrollTop: number; scrollHeight: number; clientHeight: number }
): void {
  Object.defineProperties(element, {
    scrollTop: { value: geometry.scrollTop, writable: true, configurable: true },
    scrollHeight: { value: geometry.scrollHeight, writable: true, configurable: true },
    clientHeight: { value: geometry.clientHeight, writable: true, configurable: true }
  })
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('keeps following across shrink-clamp and regrow, while detaching an unmarked upward scroll without shrink', () => {
  const resizeCallbacks: (() => void)[] = []
  class StubResizeObserver {
    private readonly callback: () => void
    constructor(callback: ResizeObserverCallback) {
      this.callback = () => callback([], this)
      resizeCallbacks.push(this.callback)
    }
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  vi.stubGlobal('ResizeObserver', StubResizeObserver)

  function mountScenario() {
    const onLeaveEnd = vi.fn()
    const scrollToEnd = vi.fn()
    const apiRef: { current: NativeChatTranscriptScroll | null } = { current: null }
    let scrollerEl: HTMLDivElement | null = null
    let pending: { scrollTop: number; scrollHeight: number; clientHeight: number } | null = null
    const takePendingApplicationGeometry = () => {
      const next = pending
      pending = null
      return next
    }
    const setPending = (
      geometry: { scrollTop: number; scrollHeight: number; clientHeight: number } | null
    ) => {
      pending = geometry
    }

    function Harness() {
      const scrollRef = useRef<HTMLDivElement | null>(null)
      const contentRef = useRef<HTMLDivElement | null>(null)
      const scroll = useNativeChatTranscriptScroll({
        scrollRef,
        contentRef,
        itemCount: 20,
        isWorking: true,
        showsTailRow: false,
        isVisible: true,
        alignToViewportTop: RETURN_FALSE,
        isAlignPending: RETURN_FALSE,
        scrollToEnd,
        restoreScrollOffset: NOOP,
        consumeProgrammaticScroll: RETURN_FALSE,
        takePendingApplicationGeometry,
        reconcileReaderScroll: NOOP,
        onLeaveEnd,
        transcriptKey: 'chat-1'
      })
      useEffect(() => {
        apiRef.current = scroll
        scrollerEl = scrollRef.current
      })
      return (
        <div
          ref={(node) => {
            scrollRef.current = node
            if (node) {
              setGeometry(node, { scrollTop: 2500, scrollHeight: 3000, clientHeight: 500 })
            }
          }}
          onScroll={scroll.onScroll}
        >
          <div ref={contentRef} />
        </div>
      )
    }

    const view = render(<Harness />)
    const scroller = scrollerEl
    if (!scroller) {
      throw new Error('scroller not mounted')
    }
    scrollToEnd.mockClear()
    return { view, scroller, apiRef, onLeaveEnd, scrollToEnd, setPending }
  }

  // Scenario: shrink clamps scrollTop to (2430, 2930), resize pin is a no-op, regrow back to 3000, unmarked scroll fires.
  const churn = mountScenario()
  setGeometry(churn.scroller, { scrollTop: 2430, scrollHeight: 2930, clientHeight: 500 })
  act(() => {
    for (const callback of resizeCallbacks) {
      callback()
    }
  })
  churn.scrollToEnd.mockClear()
  setGeometry(churn.scroller, { scrollTop: 2430, scrollHeight: 3000, clientHeight: 500 })
  act(() => {
    fireEvent.scroll(churn.scroller)
  })
  expect(churn.apiRef.current?.isFollowingEnd()).toBe(true)
  expect(churn.onLeaveEnd).not.toHaveBeenCalled()
  expect(churn.scrollToEnd).toHaveBeenCalledOnce()
  churn.view.unmount()

  // Scenario: same shrink-clamp and regrow while a prior application landing is still queued.
  const churnWithPending = mountScenario()
  churnWithPending.setPending({ scrollTop: 2500, scrollHeight: 3000, clientHeight: 500 })
  setGeometry(churnWithPending.scroller, { scrollTop: 2430, scrollHeight: 2930, clientHeight: 500 })
  act(() => {
    for (const callback of resizeCallbacks) {
      callback()
    }
  })
  churnWithPending.scrollToEnd.mockClear()
  setGeometry(churnWithPending.scroller, { scrollTop: 2430, scrollHeight: 3000, clientHeight: 500 })
  act(() => {
    fireEvent.scroll(churnWithPending.scroller)
  })
  expect(churnWithPending.apiRef.current?.isFollowingEnd()).toBe(true)
  expect(churnWithPending.onLeaveEnd).not.toHaveBeenCalled()
  expect(churnWithPending.scrollToEnd).toHaveBeenCalledOnce()
  churnWithPending.view.unmount()

  // Control: without the shrink step, the same unmarked scroll at (2430, 3000) detaches.
  const control = mountScenario()
  setGeometry(control.scroller, { scrollTop: 2430, scrollHeight: 3000, clientHeight: 500 })
  act(() => {
    fireEvent.scroll(control.scroller)
  })
  expect(control.apiRef.current?.isFollowingEnd()).toBe(false)
  expect(control.onLeaveEnd).toHaveBeenCalledOnce()
  expect(control.scrollToEnd).not.toHaveBeenCalled()
  control.view.unmount()
})
