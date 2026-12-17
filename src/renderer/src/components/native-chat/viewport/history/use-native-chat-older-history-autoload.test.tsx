// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { useEffect, useRef, useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { NATIVE_CHAT_FOLLOW_REARM_PX } from '../scroll/native-chat-autoscroll'
import type { NativeChatOlderPageResult } from './native-chat-pagination'
import {
  useNativeChatOlderHistoryAutoload,
  type NativeChatOlderHistoryAutoload
} from './use-native-chat-older-history-autoload'

type ObserverInstance = {
  options?: IntersectionObserverInit
  trigger: (isIntersecting?: boolean) => void
}

function setLayout(
  root: HTMLElement,
  content: HTMLElement,
  layout: { clientHeight: number; scrollHeight: number; contentHeight: number }
): void {
  Object.defineProperties(root, {
    clientHeight: { value: layout.clientHeight, writable: true, configurable: true },
    scrollHeight: { value: layout.scrollHeight, writable: true, configurable: true }
  })
  Object.defineProperty(content, 'offsetHeight', {
    value: layout.contentHeight,
    writable: true,
    configurable: true
  })
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function makeIntersectionEntry(
  isIntersecting: boolean,
  target: Element
): IntersectionObserverEntry {
  const rect: DOMRectReadOnly = {
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    toJSON: () => ({})
  }
  return {
    boundingClientRect: rect,
    intersectionRatio: isIntersecting ? 1 : 0,
    intersectionRect: rect,
    isIntersecting,
    rootBounds: null,
    target,
    time: 0
  }
}

it('bounds underfill auto-loading while following, re-arms on historyKey change, and keeps browsing unbounded', async () => {
  const observers: ObserverInstance[] = []
  class StubIntersectionObserver implements IntersectionObserver {
    private readonly callback: IntersectionObserverCallback
    private disconnected = false
    private observedTarget: Element | null = null
    constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
      this.callback = callback
      observers.push({
        options,
        trigger: (isIntersecting = true) => {
          if (this.disconnected) {
            return
          }
          const target = this.observedTarget ?? document.createElement('div')
          this.callback([makeIntersectionEntry(isIntersecting, target)], this)
        }
      })
    }
    observe(target: Element): void {
      this.observedTarget = target
    }
    unobserve(): void {}
    disconnect(): void {
      this.disconnected = true
    }
    takeRecords(): IntersectionObserverEntry[] {
      return []
    }
    readonly root = null
    readonly rootMargin = ''
    readonly scrollMargin = ''
    readonly thresholds: readonly number[] = []
  }
  vi.stubGlobal('IntersectionObserver', StubIntersectionObserver)

  function mountCase(initial: {
    autoLoad: boolean
    historyKey: string
    clientHeight: number
    scrollHeight: number
    contentHeight: number
    onLoad?: (page: number, content: HTMLDivElement, root: HTMLDivElement) => void
  }) {
    observers.length = 0
    const apiRef: { current: NativeChatOlderHistoryAutoload | null } = { current: null }
    let rootEl: HTMLDivElement | null = null
    let contentEl: HTMLDivElement | null = null
    let loads = 0
    const loadEarlier = vi.fn(async (): Promise<NativeChatOlderPageResult> => {
      loads += 1
      if (contentEl && rootEl) {
        initial.onLoad?.(loads, contentEl, rootEl)
      }
      return 'applied'
    })

    function Harness({ autoLoad, historyKey }: { autoLoad: boolean; historyKey: string }) {
      const scrollRef = useRef<HTMLDivElement | null>(null)
      const contentRef = useRef<HTMLDivElement | null>(null)
      const [loadingEarlier, setLoadingEarlier] = useState(false)
      const wrappedLoad = async (): Promise<NativeChatOlderPageResult> => {
        setLoadingEarlier(true)
        const result = await loadEarlier()
        setLoadingEarlier(false)
        return result
      }
      const autoload = useNativeChatOlderHistoryAutoload({
        scrollRef,
        contentRef,
        historyKey,
        isVisible: true,
        hasMore: true,
        autoLoad,
        loadingEarlier,
        loadEarlier: wrappedLoad
      })
      useEffect(() => {
        apiRef.current = autoload
        rootEl = scrollRef.current
        contentEl = contentRef.current
      })
      return (
        <div
          ref={(node) => {
            scrollRef.current = node
            if (node && contentRef.current) {
              setLayout(node, contentRef.current, initial)
            }
          }}
        >
          <div ref={autoload.sentinelRef} />
          <div
            ref={(node) => {
              contentRef.current = node
              if (scrollRef.current && node) {
                setLayout(scrollRef.current, node, initial)
              }
            }}
          />
        </div>
      )
    }

    const view = render(<Harness autoLoad={initial.autoLoad} historyKey={initial.historyKey} />)
    const fire = async () => {
      await act(async () => {
        observers.at(-1)?.trigger(true)
        await Promise.resolve()
      })
    }
    return {
      view,
      apiRef,
      loadEarlier,
      fire,
      rerenderProps: (next: { autoLoad: boolean; historyKey: string }) =>
        view.rerender(<Harness autoLoad={next.autoLoad} historyKey={next.historyKey} />)
    }
  }

  // 1. autoLoad=false, underfilled root, constant content height (folded backlog) -> 1 load then manual fallback.
  const folded = mountCase({
    autoLoad: false,
    historyKey: 'claude:s1:0',
    clientHeight: 600,
    scrollHeight: 300,
    contentHeight: 220
  })
  expect(observers.at(-1)?.options?.rootMargin).toBe('0px')
  expect(observers.at(-1)?.options?.threshold).toEqual([0, 1])
  await folded.fire()
  await folded.fire()
  await folded.fire()
  expect(folded.loadEarlier).toHaveBeenCalledTimes(1)
  expect(folded.apiRef.current?.isAutoLoadEnabled).toBe(false)
  expect(folded.apiRef.current?.loadFailed).toBe(false)

  // Re-arms when historyKey changes (trim bumps olderHistoryGeneration).
  folded.rerenderProps({ autoLoad: false, historyKey: 'claude:s1:1' })
  expect(folded.apiRef.current?.isAutoLoadEnabled).toBe(true)
  await folded.fire()
  await folded.fire()
  expect(folded.loadEarlier).toHaveBeenCalledTimes(2)
  expect(folded.apiRef.current?.isAutoLoadEnabled).toBe(false)
  folded.view.unmount()

  // 2. autoLoad=false, underfilled root, growing content height -> 4 loads then manual fallback.
  const growing = mountCase({
    autoLoad: false,
    historyKey: 'claude:s2:0',
    clientHeight: 600,
    scrollHeight: 200,
    contentHeight: 120,
    onLoad: (page, content, root) => {
      setLayout(root, content, {
        clientHeight: 600,
        scrollHeight: 200 + page * 60,
        contentHeight: 120 + page * 60
      })
    }
  })
  for (let i = 0; i < 6; i += 1) {
    await growing.fire()
  }
  expect(growing.loadEarlier).toHaveBeenCalledTimes(4)
  expect(growing.apiRef.current?.isAutoLoadEnabled).toBe(false)
  expect(growing.apiRef.current?.loadFailed).toBe(false)
  growing.view.unmount()

  // 3. autoLoad=false, overflowing root -> 0 loads.
  const overflowing = mountCase({
    autoLoad: false,
    historyKey: 'claude:s3:0',
    clientHeight: 600,
    scrollHeight: 600 + NATIVE_CHAT_FOLLOW_REARM_PX + 1,
    contentHeight: 540
  })
  await overflowing.fire()
  expect(overflowing.loadEarlier).toHaveBeenCalledTimes(0)
  expect(overflowing.apiRef.current?.isAutoLoadEnabled).toBe(true)
  overflowing.view.unmount()

  // 4. autoLoad=false, hidden / 0x0 pane -> 0 loads.
  const hidden = mountCase({
    autoLoad: false,
    historyKey: 'claude:s4:0',
    clientHeight: 0,
    scrollHeight: 0,
    contentHeight: 0
  })
  await hidden.fire()
  expect(hidden.loadEarlier).toHaveBeenCalledTimes(0)
  hidden.view.unmount()

  // 5. autoLoad=true (browsing) stays unbounded even with constant height.
  const browsing = mountCase({
    autoLoad: true,
    historyKey: 'claude:s5:0',
    clientHeight: 600,
    scrollHeight: 300,
    contentHeight: 220
  })
  expect(observers.at(-1)?.options?.rootMargin).toBe('600px 0px 0px 0px')
  for (let i = 0; i < 6; i += 1) {
    await browsing.fire()
  }
  expect(browsing.loadEarlier).toHaveBeenCalledTimes(6)
  expect(browsing.apiRef.current?.isAutoLoadEnabled).toBe(true)
  browsing.view.unmount()

  // 6. Back-to-back observer callbacks before loadingEarlier commits must not prematurely latch.
  const rapid = mountCase({
    autoLoad: false,
    historyKey: 'claude:s6:0',
    clientHeight: 600,
    scrollHeight: 200,
    contentHeight: 120
  })
  await act(async () => {
    const observer = observers.at(-1)
    observer?.trigger(true)
    observer?.trigger(true)
    await Promise.resolve()
  })
  expect(rapid.loadEarlier).toHaveBeenCalledTimes(1)
  expect(rapid.apiRef.current?.isAutoLoadEnabled).toBe(true)
  rapid.view.unmount()

  // 7. Switching autoLoad false -> true with the same historyKey after a fill stop re-enables unbounded browsing.
  const resumed = mountCase({
    autoLoad: false,
    historyKey: 'claude:s7:0',
    clientHeight: 600,
    scrollHeight: 300,
    contentHeight: 220
  })
  await resumed.fire()
  await resumed.fire()
  expect(resumed.loadEarlier).toHaveBeenCalledTimes(1)
  expect(resumed.apiRef.current?.isAutoLoadEnabled).toBe(false)
  expect(resumed.apiRef.current?.loadFailed).toBe(false)

  resumed.rerenderProps({ autoLoad: true, historyKey: 'claude:s7:0' })
  expect(resumed.apiRef.current?.isAutoLoadEnabled).toBe(true)
  expect(observers.at(-1)?.options?.rootMargin).toBe('600px 0px 0px 0px')
  for (let i = 0; i < 5; i += 1) {
    await resumed.fire()
  }
  expect(resumed.loadEarlier).toHaveBeenCalledTimes(6)
  expect(resumed.apiRef.current?.isAutoLoadEnabled).toBe(true)
  resumed.view.unmount()
})
