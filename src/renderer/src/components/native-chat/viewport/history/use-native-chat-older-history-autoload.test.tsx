// @vitest-environment happy-dom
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

const originalIntersectionObserver = globalThis.IntersectionObserver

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

    // Toggling loadingEarlier re-observes so consecutive pages fill up to clientHeight + 1.
    rerender({ loadingEarlier: true })
    expect(observers[0]?.disconnected).toBe(true)
    Object.defineProperty(root, 'scrollHeight', { configurable: true, value: 601 })
    rerender({ loadingEarlier: false })
    expect(observers).toHaveLength(2)

    act(() => {
      triggerIntersection(observers[1]!, true)
    })
    expect(loadEarlier).toHaveBeenCalledTimes(2)

    // Once content overflows (> clientHeight + 1), further intersections must not load.
    rerender({ loadingEarlier: true })
    Object.defineProperty(root, 'scrollHeight', { configurable: true, value: 602 })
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

  it('keeps the 600px prefetch margin when autoLoad is true', () => {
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
        autoLoad: true,
        loadingEarlier: false,
        loadEarlier
      })
    )

    act(() => {
      result.current.sentinelRef(sentinel)
    })

    expect(observers).toHaveLength(1)
    expect(observers[0]?.options?.rootMargin).toBe(
      `${NATIVE_CHAT_OLDER_HISTORY_PREFETCH_PX}px 0px 0px 0px`
    )

    act(() => {
      triggerIntersection(observers[0]!, true)
    })

    expect(loadEarlier).toHaveBeenCalledTimes(1)
  })
})
