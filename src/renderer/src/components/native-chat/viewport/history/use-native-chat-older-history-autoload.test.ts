// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NativeChatOlderPageResult } from '@/runtime/native-chat/session-read/native-chat-pagination'
import { readerGestureDirection, type ReaderGesture } from '../scroll/native-chat-autoscroll'
import { useNativeChatReaderScrollInput } from '../scroll/native-chat-reader-scroll-input'
import type { NativeChatCatchUp } from './native-chat-catch-up'
import { useNativeChatOlderHistoryAutoload } from './use-native-chat-older-history-autoload'

class AlwaysInViewObserver {
  constructor(private readonly report: (entries: { isIntersecting: boolean }[]) => void) {}
  observe(): void {
    this.report([{ isIntersecting: true }])
  }
  disconnect(): void {}
}

type PendingRead = (result: NativeChatOlderPageResult) => void

type HarnessProps = {
  autoLoad?: boolean
  pausesFill?: boolean
  catchUp?: NativeChatCatchUp
  hasMore?: boolean
  isVisible?: boolean
}

function createViewport() {
  const root = document.createElement('div')
  const sentinel = document.createElement('div')
  root.appendChild(sentinel)
  document.body.appendChild(root)

  let scrollHeight = 900
  let scrollTop = 0
  Object.defineProperty(root, 'clientHeight', { value: 900, configurable: true })
  Object.defineProperty(root, 'scrollHeight', {
    get: () => scrollHeight,
    configurable: true
  })
  Object.defineProperty(root, 'scrollTop', {
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = value
    },
    configurable: true
  })
  return {
    root,
    sentinel,
    setScrollHeight: (value: number) => {
      scrollHeight = value
    }
  }
}

function wheelEvent(root: HTMLDivElement, deltaY: number): React.WheelEvent<HTMLDivElement> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal synthetic wheel event for reader scroll input.
  return {
    deltaY,
    ctrlKey: false,
    target: root,
    currentTarget: root
  } as unknown as React.WheelEvent<HTMLDivElement>
}

function keyEvent(
  root: HTMLDivElement,
  key: string,
  shiftKey = false
): React.KeyboardEvent<HTMLDivElement> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal synthetic keyboard event for reader scroll input.
  return {
    key,
    shiftKey,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    defaultPrevented: false,
    nativeEvent: { isComposing: false },
    target: root,
    currentTarget: root
  } as unknown as React.KeyboardEvent<HTMLDivElement>
}

function renderAutoloadHarness(initialProps: HarnessProps = {}) {
  const { root, sentinel, setScrollHeight } = createViewport()
  const pendingReads: PendingRead[] = []
  const loadCalls = vi.fn<() => Promise<NativeChatOlderPageResult>>()

  const hook = renderHook(
    ({
      autoLoad = false,
      pausesFill = false,
      catchUp = null,
      hasMore = true,
      isVisible = true
    }: HarnessProps) => {
      const scrollRef = useRef<HTMLDivElement | null>(root)
      const [loadingEarlier, setLoadingEarlier] = useState(false)
      const loadEarlier = useCallback(() => {
        setLoadingEarlier(true)
        const promise = new Promise<NativeChatOlderPageResult>((resolve) => {
          pendingReads.push((result) => {
            setLoadingEarlier(false)
            resolve(result)
          })
        })
        loadCalls.mockReturnValueOnce(promise)
        return loadCalls()
      }, [])

      const olderHistory = useNativeChatOlderHistoryAutoload({
        scrollRef,
        historyKey: 'chat:0',
        isVisible,
        hasMore,
        autoLoad,
        pausesFill,
        catchUp,
        loadingEarlier,
        loadEarlier
      })
      const { sentinelRef, onTopScrollIntent } = olderHistory
      useEffect(() => sentinelRef(sentinel), [sentinelRef])

      const onReaderScroll = useCallback(
        (gesture?: ReaderGesture) => {
          if (
            gesture &&
            readerGestureDirection(gesture) === -1 &&
            scrollRef.current &&
            scrollRef.current.scrollTop <= 1
          ) {
            onTopScrollIntent()
          }
        },
        [onTopScrollIntent]
      )
      const readerInput = useNativeChatReaderScrollInput(scrollRef, {
        onReaderScroll,
        onLeaveEnd: () => {},
        onScrollGesture: () => {}
      })
      return { olderHistory, readerInput }
    },
    { initialProps }
  )

  const resolveNextRead = async (result: NativeChatOlderPageResult = 'applied') => {
    const resolve = pendingReads.shift()
    expect(resolve).toBeDefined()
    await act(async () => {
      resolve?.(result)
      await Promise.resolve()
    })
  }

  const latchFillCap = async () => {
    for (let page = 0; page < 4; page++) {
      await resolveNextRead('applied')
    }
    expect(loadCalls).toHaveBeenCalledTimes(4)
    expect(hook.result.current.olderHistory.isAutoLoadEnabled).toBe(false)
  }

  return { root, setScrollHeight, loadCalls, pendingReads, hook, resolveNextRead, latchFillCap }
}

describe('useNativeChatOlderHistoryAutoload top scroll intent', () => {
  beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', AlwaysInViewObserver)
  })

  afterEach(() => {
    cleanup()
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('starts one bounded 4-page batch on upward wheel and keys at scrollTop <= 1 after fill cap latches', async () => {
    const { root, setScrollHeight, loadCalls, hook, resolveNextRead, latchFillCap } =
      renderAutoloadHarness()
    await latchFillCap()

    // Wheel up at scrollTop = 0 resets the latched batch and loads up to 4 more pages, then re-latches.
    act(() => {
      hook.result.current.readerInput.scrollerProps.onWheel?.(wheelEvent(root, -40))
    })
    for (let page = 0; page < 4; page++) {
      await resolveNextRead('applied')
    }
    expect(loadCalls).toHaveBeenCalledTimes(8)
    expect(hook.result.current.olderHistory.isAutoLoadEnabled).toBe(false)

    // Each upward scroll key at scrollTop <= 1 also starts a fresh bounded batch.
    for (const [key, shift, scrollTop] of [
      ['PageUp', false, 0],
      ['ArrowUp', false, 1],
      ['Home', false, 0],
      [' ', true, 0]
    ] as const) {
      root.scrollTop = scrollTop
      const before = loadCalls.mock.calls.length
      act(() => {
        hook.result.current.readerInput.scrollerProps.onKeyDown?.(keyEvent(root, key, shift))
      })
      for (let page = 0; page < 4; page++) {
        await resolveNextRead('applied')
      }
      expect(loadCalls).toHaveBeenCalledTimes(before + 4)
      expect(hook.result.current.olderHistory.isAutoLoadEnabled).toBe(false)
    }

    // Stops early inside the batch once a page fills the viewport past clientHeight + 4.
    const beforeFill = loadCalls.mock.calls.length
    act(() => {
      hook.result.current.readerInput.scrollerProps.onWheel?.(wheelEvent(root, -40))
    })
    setScrollHeight(1000)
    await resolveNextRead('applied')
    expect(loadCalls).toHaveBeenCalledTimes(beforeFill + 1)
  })

  it('ignores downward scroll and upward scroll when scrollTop > 1', async () => {
    const { root, loadCalls, hook, latchFillCap } = renderAutoloadHarness()
    await latchFillCap()

    // Downward wheel and keys at scrollTop = 0 do not resume loading.
    act(() => {
      hook.result.current.readerInput.scrollerProps.onWheel?.(wheelEvent(root, 40))
      hook.result.current.readerInput.scrollerProps.onKeyDown?.(keyEvent(root, 'PageDown'))
      hook.result.current.readerInput.scrollerProps.onKeyDown?.(keyEvent(root, 'ArrowDown'))
      hook.result.current.readerInput.scrollerProps.onKeyDown?.(keyEvent(root, 'End'))
      hook.result.current.readerInput.scrollerProps.onKeyDown?.(keyEvent(root, ' ', false))
    })
    expect(loadCalls).toHaveBeenCalledTimes(4)
    expect(hook.result.current.olderHistory.isAutoLoadEnabled).toBe(false)

    // Upward wheel and keys with scrollTop > 1 do not trigger top scroll intent.
    root.scrollTop = 2
    act(() => {
      hook.result.current.readerInput.scrollerProps.onWheel?.(wheelEvent(root, -40))
      hook.result.current.readerInput.scrollerProps.onKeyDown?.(keyEvent(root, 'PageUp'))
      hook.result.current.readerInput.scrollerProps.onKeyDown?.(keyEvent(root, 'ArrowUp'))
      hook.result.current.readerInput.scrollerProps.onKeyDown?.(keyEvent(root, 'Home'))
    })
    expect(loadCalls).toHaveBeenCalledTimes(4)
    expect(hook.result.current.olderHistory.isAutoLoadEnabled).toBe(false)
  })

  it('does not auto-retry on upward scroll after a read error and still requires explicit retry', async () => {
    const { root, setScrollHeight, loadCalls, hook, resolveNextRead } = renderAutoloadHarness()
    await resolveNextRead('failed')
    expect(loadCalls).toHaveBeenCalledTimes(1)
    expect(hook.result.current.olderHistory.loadFailed).toBe(true)
    expect(hook.result.current.olderHistory.isAutoLoadEnabled).toBe(false)

    // Repeated upward wheel and key gestures must not retry a failed read.
    act(() => {
      hook.result.current.readerInput.scrollerProps.onWheel?.(wheelEvent(root, -40))
      hook.result.current.readerInput.scrollerProps.onKeyDown?.(keyEvent(root, 'PageUp'))
    })
    expect(loadCalls).toHaveBeenCalledTimes(1)
    expect(hook.result.current.olderHistory.loadFailed).toBe(true)

    // Explicit Retry clears the error and loads again.
    act(() => {
      hook.result.current.olderHistory.loadEarlierManually()
    })
    expect(loadCalls).toHaveBeenCalledTimes(2)
    setScrollHeight(1000)
    await resolveNextRead('applied')
    expect(hook.result.current.olderHistory.loadFailed).toBe(false)
    expect(hook.result.current.olderHistory.isAutoLoadEnabled).toBe(true)
  })

  it('loads one page on upward scroll at top when IntersectionObserver is unavailable', async () => {
    vi.stubGlobal('IntersectionObserver', undefined)
    const { root, loadCalls, hook, resolveNextRead } = renderAutoloadHarness()
    expect(loadCalls).toHaveBeenCalledTimes(0)
    expect(hook.result.current.olderHistory.isAutoLoadEnabled).toBe(false)

    // Paused fill does not load on upward scroll.
    hook.rerender({ pausesFill: true })
    act(() => {
      hook.result.current.readerInput.scrollerProps.onWheel?.(wheelEvent(root, -40))
    })
    expect(loadCalls).toHaveBeenCalledTimes(0)

    // Unpaused upward scroll loads one page and ignores duplicate scrolls while in flight.
    hook.rerender({ pausesFill: false })
    act(() => {
      hook.result.current.readerInput.scrollerProps.onWheel?.(wheelEvent(root, -40))
    })
    act(() => {
      hook.result.current.readerInput.scrollerProps.onWheel?.(wheelEvent(root, -40))
    })
    expect(loadCalls).toHaveBeenCalledTimes(1)
    await resolveNextRead('applied')
    expect(loadCalls).toHaveBeenCalledTimes(1)
  })
})
