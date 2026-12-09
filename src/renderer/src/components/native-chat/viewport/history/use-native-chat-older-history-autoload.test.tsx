// @vitest-environment happy-dom
import { useLayoutEffect } from 'react'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  NATIVE_CHAT_OLDER_HISTORY_PREFETCH_PX,
  useNativeChatOlderHistoryAutoload
} from './use-native-chat-older-history-autoload'

type RecordedObserver = {
  instance: IntersectionObserver
  callback: IntersectionObserverCallback
  options: IntersectionObserverInit | undefined
  observed: Element[]
  disconnected: boolean
}

type RecordedResizeObserver = {
  instance: ResizeObserver
  callback: ResizeObserverCallback
  observed: Element[]
  disconnected: boolean
}

const originalIntersectionObserver = globalThis.IntersectionObserver
const originalResizeObserver = globalThis.ResizeObserver

function installMockIntersectionObserver(): RecordedObserver[] {
  const observers: RecordedObserver[] = []

  class MockIntersectionObserver implements IntersectionObserver {
    readonly root: Element | Document | null
    readonly rootMargin: string
    readonly scrollMargin = '0px'
    readonly thresholds: readonly number[]
    private readonly record: RecordedObserver

    constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
      this.root = options?.root ?? null
      this.rootMargin = options?.rootMargin ?? ''
      this.thresholds = Array.isArray(options?.threshold)
        ? options.threshold
        : [options?.threshold ?? 0]
      this.record = { instance: this, callback, options, observed: [], disconnected: false }
      observers.push(this.record)
    }

    observe(target: Element): void {
      this.record.observed.push(target)
    }

    unobserve(): void {}

    disconnect(): void {
      this.record.disconnected = true
    }

    takeRecords(): IntersectionObserverEntry[] {
      return []
    }
  }

  vi.stubGlobal('IntersectionObserver', MockIntersectionObserver)
  return observers
}

function installMockResizeObserver(): RecordedResizeObserver[] {
  const observers: RecordedResizeObserver[] = []

  class MockResizeObserver implements ResizeObserver {
    private readonly record: RecordedResizeObserver

    constructor(callback: ResizeObserverCallback) {
      this.record = { instance: this, callback, observed: [], disconnected: false }
      observers.push(this.record)
    }

    observe(target: Element): void {
      this.record.observed.push(target)
    }

    unobserve(): void {}

    disconnect(): void {
      this.record.disconnected = true
    }
  }

  vi.stubGlobal('ResizeObserver', MockResizeObserver)
  return observers
}

function makeScrollRoot(clientHeight: number, scrollHeight: number): HTMLDivElement {
  const root = document.createElement('div')
  let currentClientHeight = clientHeight
  let currentScrollHeight = scrollHeight
  Object.defineProperties(root, {
    clientHeight: {
      configurable: true,
      get: () => currentClientHeight,
      set: (value: number) => {
        currentClientHeight = value
      }
    },
    scrollHeight: {
      configurable: true,
      get: () => currentScrollHeight,
      set: (value: number) => {
        currentScrollHeight = value
      }
    }
  })
  return root
}

function triggerIntersection(observer: RecordedObserver, isIntersecting: boolean): void {
  const rect = new DOMRect()
  const entry: IntersectionObserverEntry = {
    boundingClientRect: rect,
    intersectionRatio: isIntersecting ? 1 : 0,
    intersectionRect: rect,
    isIntersecting,
    rootBounds: null,
    target: observer.observed[0] ?? document.createElement('div'),
    time: 0
  }
  observer.callback([entry], observer.instance)
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  globalThis.IntersectionObserver = originalIntersectionObserver
  globalThis.ResizeObserver = originalResizeObserver
})

describe('useNativeChatOlderHistoryAutoload', () => {
  it('fills an underfilled viewport when autoLoad is false and stops once it overflows', () => {
    const observers = installMockIntersectionObserver()
    const root = makeScrollRoot(600, 300)
    const sentinel = document.createElement('div')
    const scrollRef = { current: root }
    const loadEarlier = vi.fn(async () => 'applied' as const)

    const { result, rerender } = renderHook(
      ({ loadingEarlier }: { loadingEarlier: boolean }) =>
        useNativeChatOlderHistoryAutoload({
          scrollRef,
          historyKey: 'session:1',
          isVisible: true,
          hasMore: true,
          autoLoad: false,
          loadingEarlier,
          loadEarlier
        }),
      { initialProps: { loadingEarlier: false } }
    )

    act(() => {
      result.current.sentinelRef(sentinel)
    })

    expect(result.current.isAutoLoadEnabled).toBe(true)
    expect(observers).toHaveLength(1)
    expect(observers[0]?.options?.root).toBe(root)
    expect(observers[0]?.options?.rootMargin).toBe('0px')

    act(() => {
      triggerIntersection(observers[0]!, true)
    })
    expect(loadEarlier).toHaveBeenCalledTimes(1)

    // Toggling loadingEarlier re-observes so consecutive pages fill up to clientHeight + NATIVE_CHAT_FOLLOW_REARM_PX.
    rerender({ loadingEarlier: true })
    expect(observers[0]?.disconnected).toBe(true)
    Object.defineProperty(root, 'scrollHeight', { configurable: true, value: 604 })
    rerender({ loadingEarlier: false })
    expect(observers).toHaveLength(2)

    act(() => {
      triggerIntersection(observers[1]!, true)
    })
    expect(loadEarlier).toHaveBeenCalledTimes(2)

    // Once content overflows (> clientHeight + NATIVE_CHAT_FOLLOW_REARM_PX), further intersections must not load.
    rerender({ loadingEarlier: true })
    Object.defineProperty(root, 'scrollHeight', { configurable: true, value: 605 })
    rerender({ loadingEarlier: false })
    expect(observers).toHaveLength(3)

    act(() => {
      triggerIntersection(observers[2]!, true)
    })
    expect(loadEarlier).toHaveBeenCalledTimes(2)
  })

  it('triggers zero loads when autoLoad is false and the viewport already overflows', () => {
    const observers = installMockIntersectionObserver()
    const root = makeScrollRoot(600, 1200)
    const sentinel = document.createElement('div')
    const scrollRef = { current: root }
    const loadEarlier = vi.fn(async () => 'applied' as const)

    const { result } = renderHook(() =>
      useNativeChatOlderHistoryAutoload({
        scrollRef,
        historyKey: 'session:1',
        isVisible: true,
        hasMore: true,
        autoLoad: false,
        loadingEarlier: false,
        loadEarlier
      })
    )

    act(() => {
      result.current.sentinelRef(sentinel)
    })

    expect(observers).toHaveLength(1)
    expect(observers[0]?.options?.rootMargin).toBe('0px')

    act(() => {
      triggerIntersection(observers[0]!, true)
    })

    expect(loadEarlier).toHaveBeenCalledTimes(0)
  })

  it('keeps the 600px prefetch margin and creates no ResizeObserver when autoLoad is true', () => {
    const observers = installMockIntersectionObserver()
    const resizeObservers = installMockResizeObserver()
    const root = makeScrollRoot(600, 1200)
    const sentinel = document.createElement('div')
    const scrollRef = { current: root }
    const loadEarlier = vi.fn(async () => 'applied' as const)

    const { result } = renderHook(() =>
      useNativeChatOlderHistoryAutoload({
        scrollRef,
        historyKey: 'session:1',
        isVisible: true,
        hasMore: true,
        autoLoad: true,
        loadingEarlier: false,
        loadEarlier
      })
    )

    act(() => {
      result.current.sentinelRef(sentinel)
    })

    expect(observers).toHaveLength(1)
    expect(resizeObservers).toHaveLength(0)
    expect(observers[0]?.options?.rootMargin).toBe(
      `${NATIVE_CHAT_OLDER_HISTORY_PREFETCH_PX}px 0px 0px 0px`
    )

    act(() => {
      triggerIntersection(observers[0]!, true)
    })

    expect(loadEarlier).toHaveBeenCalledTimes(1)
  })

  it('does not load when autoLoad is false and the viewport has zero layout height', () => {
    const observers = installMockIntersectionObserver()
    const root = makeScrollRoot(0, 0)
    const sentinel = document.createElement('div')
    const scrollRef = { current: root }
    const loadEarlier = vi.fn(async () => 'applied' as const)

    const { result } = renderHook(() =>
      useNativeChatOlderHistoryAutoload({
        scrollRef,
        historyKey: 'session:1',
        isVisible: true,
        hasMore: true,
        autoLoad: false,
        loadingEarlier: false,
        loadEarlier
      })
    )

    act(() => {
      result.current.sentinelRef(sentinel)
    })

    act(() => {
      triggerIntersection(observers[0]!, true)
    })

    expect(loadEarlier).toHaveBeenCalledTimes(0)
  })

  it('rejects a stale autoLoad=true intersection callback after autoLoad commits to false on an overflowing root', () => {
    const observers = installMockIntersectionObserver()
    const root = makeScrollRoot(600, 620)
    const sentinel = document.createElement('div')
    const scrollRef = { current: root }
    const loadEarlier = vi.fn(async () => 'applied' as const)
    let staleObserver: RecordedObserver | null = null

    const { result, rerender } = renderHook(
      ({ autoLoad }: { autoLoad: boolean }) => {
        const hook = useNativeChatOlderHistoryAutoload({
          scrollRef,
          historyKey: 'session:1',
          isVisible: true,
          hasMore: true,
          autoLoad,
          loadingEarlier: false,
          loadEarlier
        })
        useLayoutEffect(() => {
          if (!autoLoad && staleObserver) {
            triggerIntersection(staleObserver, true)
          }
        }, [autoLoad])
        return hook
      },
      { initialProps: { autoLoad: true } }
    )

    act(() => {
      result.current.sentinelRef(sentinel)
    })
    expect(observers).toHaveLength(1)
    staleObserver = observers[0]!

    rerender({ autoLoad: false })

    expect(loadEarlier).toHaveBeenCalledTimes(0)
  })

  it('rechecks underfill on resize when autoLoad is false and disconnects ResizeObserver on cleanup', () => {
    const observers = installMockIntersectionObserver()
    const resizeObservers = installMockResizeObserver()
    const root = makeScrollRoot(600, 620)
    const sentinel = document.createElement('div')
    const content = document.createElement('div')
    root.append(sentinel, content)
    const scrollRef = { current: root }
    const loadEarlier = vi.fn(async () => 'applied' as const)

    const { result, unmount } = renderHook(() =>
      useNativeChatOlderHistoryAutoload({
        scrollRef,
        historyKey: 'session:1',
        isVisible: true,
        hasMore: true,
        autoLoad: false,
        loadingEarlier: false,
        loadEarlier
      })
    )

    act(() => {
      result.current.sentinelRef(sentinel)
    })

    expect(resizeObservers).toHaveLength(1)
    expect(resizeObservers[0]?.observed).toEqual([root, content])

    act(() => {
      triggerIntersection(observers[0]!, true)
    })
    expect(loadEarlier).toHaveBeenCalledTimes(0)

    Object.defineProperty(root, 'clientHeight', { configurable: true, value: 700 })
    Object.defineProperty(root, 'scrollHeight', { configurable: true, value: 700 })
    act(() => {
      resizeObservers[0]!.callback([], resizeObservers[0]!.instance)
    })
    expect(loadEarlier).toHaveBeenCalledTimes(1)

    unmount()
    expect(resizeObservers[0]?.disconnected).toBe(true)
  })
})
