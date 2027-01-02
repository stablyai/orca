// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NativeChatOlderPageResult } from '@/runtime/native-chat/session-read/native-chat-pagination'
import type { ReaderGesture } from '../scroll/native-chat-autoscroll'
import {
  handleHistoryScrollIntent,
  useNativeChatReaderScrollInput
} from '../scroll/native-chat-reader-scroll-input'
import type { NativeChatCatchUp } from './native-chat-catch-up'
import { useNativeChatHistoryRetention } from './use-native-chat-history-retention'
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
  const pendingReads: {
    resolve: PendingRead
    shouldStop?: () => boolean
  }[] = []
  const loadCalls =
    vi.fn<(options?: { shouldStop?: () => boolean }) => Promise<NativeChatOlderPageResult>>()
  const retainHistory = vi.fn<() => () => void>(() => vi.fn())
  const trimHistory = vi.fn<() => void>()

  const hook = renderHook(
    ({ pausesFill = false, catchUp = null, hasMore = true, isVisible = true }: HarnessProps) => {
      const scrollRef = useRef<HTMLDivElement | null>(root)
      const [loadingEarlier, setLoadingEarlier] = useState(false)
      const loadEarlier = useCallback((options?: { shouldStop?: () => boolean }) => {
        setLoadingEarlier(true)
        const promise = new Promise<NativeChatOlderPageResult>((resolve) => {
          pendingReads.push({
            shouldStop: options?.shouldStop,
            resolve: (result) => {
              setLoadingEarlier(false)
              resolve(result)
            }
          })
        })
        loadCalls.mockReturnValueOnce(promise)
        return options ? loadCalls(options) : loadCalls()
      }, [])

      const retention = useNativeChatHistoryRetention({
        root: scrollRef,
        sourceKey: 'chat',
        isVisible,
        catchUp,
        retainHistory,
        trimHistory,
        initialHistoryAutoLoad: false
      })
      const olderHistory = useNativeChatOlderHistoryAutoload({
        scrollRef,
        historyKey: 'chat:0',
        isVisible,
        hasMore,
        autoLoad: retention.autoLoadHistory,
        pausesFill: pausesFill || retention.selecting,
        selectionRootRef: scrollRef,
        catchUp: retention.autoLoadCatchUp,
        fillsWhileWaiting: true,
        onManualLoad: retention.leaveEnd,
        loadingEarlier,
        loadEarlier
      })
      const { sentinelRef, onTopScrollIntent } = olderHistory
      const { askForOlder, leaveEnd } = retention
      useEffect(() => sentinelRef(sentinel), [sentinelRef])

      const onReaderScroll = useCallback(
        (gesture?: ReaderGesture) =>
          handleHistoryScrollIntent(gesture, scrollRef.current, askForOlder, onTopScrollIntent),
        [askForOlder, onTopScrollIntent]
      )
      const readerInput = useNativeChatReaderScrollInput(scrollRef, {
        onReaderScroll,
        onLeaveEnd: leaveEnd,
        onScrollGesture: () => {}
      })
      return { olderHistory, readerInput, retention }
    },
    { initialProps }
  )

  const resolveNextRead = async (result: NativeChatOlderPageResult = 'applied') => {
    const next = pendingReads.shift()
    expect(next).toBeDefined()
    await act(async () => {
      next?.resolve(next.shouldStop?.() && result === 'applied' ? 'superseded' : result)
      await Promise.resolve()
    })
  }

  const latchFillCap = async () => {
    for (let page = 0; page < 4; page++) {
      await resolveNextRead('applied')
    }
    expect(loadCalls).toHaveBeenCalledTimes(4)
    expect(hook.result.current.olderHistory.isAutoLoadEnabled).toBe(false)
    expect(hook.result.current.retention.autoLoadHistory).toBe(false)
  }

  return {
    root,
    setScrollHeight,
    loadCalls,
    pendingReads,
    retainHistory,
    hook,
    resolveNextRead,
    latchFillCap
  }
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

  it.each([
    { gesture: 'wheel', scrollHeight: 900, scrollTop: 0 },
    { gesture: 'wheel', scrollHeight: 901, scrollTop: 1 },
    { gesture: 'ArrowUp', scrollHeight: 900, scrollTop: 0 },
    { gesture: 'ArrowUp', scrollHeight: 901, scrollTop: 1 }
  ] as const)(
    'keeps $gesture at scrollTop=$scrollTop bounded at 8 reads without entering browsing',
    async ({ gesture, scrollHeight, scrollTop }) => {
      const {
        root,
        setScrollHeight,
        loadCalls,
        pendingReads,
        retainHistory,
        hook,
        resolveNextRead,
        latchFillCap
      } = renderAutoloadHarness()
      setScrollHeight(scrollHeight)
      root.scrollTop = scrollTop
      await latchFillCap()

      const triggerUp = () => {
        if (gesture === 'wheel') {
          hook.result.current.readerInput.scrollerProps.onWheel?.(wheelEvent(root, -40))
        } else {
          hook.result.current.readerInput.scrollerProps.onKeyDown?.(keyEvent(root, 'ArrowUp'))
        }
      }

      act(triggerUp)
      // A repeated upward input while the batch is in flight must also keep fill mode bounded.
      act(triggerUp)

      for (let page = 0; page < 4; page++) {
        await resolveNextRead('applied')
      }
      expect(pendingReads).toHaveLength(0)
      expect(loadCalls).toHaveBeenCalledTimes(8)
      expect(hook.result.current.olderHistory.isAutoLoadEnabled).toBe(false)
      expect(hook.result.current.retention.autoLoadHistory).toBe(false)
      expect(hook.result.current.retention.reading).toBe(false)
      expect(retainHistory).not.toHaveBeenCalled()
    }
  )

  it.each([0, 1])(
    'renews a capped fill on the first upward gesture while waiting at scrollTop=%i',
    async (scrollTop) => {
      const {
        root,
        setScrollHeight,
        loadCalls,
        pendingReads,
        retainHistory,
        hook,
        resolveNextRead,
        latchFillCap
      } = renderAutoloadHarness({ catchUp: 'waiting' })
      setScrollHeight(900 + scrollTop)
      root.scrollTop = scrollTop
      await latchFillCap()
      expect(hook.result.current.retention.autoLoadCatchUp).toBe('waiting')

      act(() => {
        hook.result.current.readerInput.scrollerProps.onWheel?.(wheelEvent(root, -40))
      })
      for (let page = 0; page < 4 && pendingReads.length; page++) {
        await resolveNextRead()
      }
      expect(loadCalls).toHaveBeenCalledTimes(8)
      expect(pendingReads).toHaveLength(0)
      expect(hook.result.current.olderHistory.isAutoLoadEnabled).toBe(false)
      expect(hook.result.current.retention.browsing).toBe(false)
      expect(retainHistory).not.toHaveBeenCalled()
    }
  )

  it('starts one bounded 4-page batch on PageUp, Home, and Shift+Space and stops early once full', async () => {
    const {
      root,
      setScrollHeight,
      loadCalls,
      pendingReads,
      retainHistory,
      hook,
      resolveNextRead,
      latchFillCap
    } = renderAutoloadHarness()
    await latchFillCap()

    for (const [key, shift, scrollHeight, scrollTop] of [
      ['PageUp', false, 900, 0],
      ['Home', false, 901, 1],
      [' ', true, 901, 1]
    ] as const) {
      setScrollHeight(scrollHeight)
      root.scrollTop = scrollTop
      const before = loadCalls.mock.calls.length
      act(() => {
        hook.result.current.readerInput.scrollerProps.onKeyDown?.(keyEvent(root, key, shift))
      })
      for (let page = 0; page < 4; page++) {
        await resolveNextRead('applied')
      }
      expect(pendingReads).toHaveLength(0)
      expect(loadCalls).toHaveBeenCalledTimes(before + 4)
      expect(hook.result.current.olderHistory.isAutoLoadEnabled).toBe(false)
      expect(hook.result.current.retention.autoLoadHistory).toBe(false)
    }
    expect(retainHistory).not.toHaveBeenCalled()

    // Stops early inside the batch once a page fills the viewport past clientHeight + 4.
    const beforeFill = loadCalls.mock.calls.length
    act(() => {
      hook.result.current.readerInput.scrollerProps.onWheel?.(wheelEvent(root, -40))
    })
    setScrollHeight(1000)
    await resolveNextRead('applied')
    expect(pendingReads).toHaveLength(0)
    expect(loadCalls).toHaveBeenCalledTimes(beforeFill + 1)
  })

  it('ignores downward scroll on a capped page and preserves normal departure on scrollable transcripts', async () => {
    const { root, setScrollHeight, loadCalls, retainHistory, hook, latchFillCap } =
      renderAutoloadHarness()
    await latchFillCap()

    // Downward wheel and keys at scrollTop = 0 do not resume loading or enter browsing.
    act(() => {
      hook.result.current.readerInput.scrollerProps.onWheel?.(wheelEvent(root, 40))
      hook.result.current.readerInput.scrollerProps.onKeyDown?.(keyEvent(root, 'PageDown'))
      hook.result.current.readerInput.scrollerProps.onKeyDown?.(keyEvent(root, 'ArrowDown'))
      hook.result.current.readerInput.scrollerProps.onKeyDown?.(keyEvent(root, 'End'))
      hook.result.current.readerInput.scrollerProps.onKeyDown?.(keyEvent(root, ' ', false))
    })
    expect(loadCalls).toHaveBeenCalledTimes(4)
    expect(hook.result.current.olderHistory.isAutoLoadEnabled).toBe(false)
    expect(hook.result.current.retention.autoLoadHistory).toBe(false)
    expect(retainHistory).not.toHaveBeenCalled()

    // On a tall scrollable transcript (scrollTop > 1), upward scroll leaves the end normally.
    setScrollHeight(1400)
    root.scrollTop = 500
    act(() => {
      hook.result.current.readerInput.scrollerProps.onWheel?.(wheelEvent(root, -40))
    })
    expect(hook.result.current.retention.autoLoadHistory).toBe(true)
    expect(hook.result.current.retention.reading).toBe(true)
    expect(retainHistory).toHaveBeenCalledTimes(1)
  })

  it('preserves normal departure at scrollTop = 1 when the transcript is already taller than the viewport', async () => {
    const { root, setScrollHeight, retainHistory, hook, latchFillCap } = renderAutoloadHarness()
    await latchFillCap()

    setScrollHeight(1400)
    root.scrollTop = 1
    act(() => {
      hook.result.current.readerInput.scrollerProps.onKeyDown?.(keyEvent(root, 'ArrowUp'))
    })
    expect(hook.result.current.retention.autoLoadHistory).toBe(true)
    expect(hook.result.current.retention.reading).toBe(true)
    expect(retainHistory).toHaveBeenCalledTimes(1)
  })

  it('does not auto-retry on upward scroll after a read error and still requires explicit retry', async () => {
    const { root, setScrollHeight, loadCalls, retainHistory, hook, resolveNextRead } =
      renderAutoloadHarness()
    setScrollHeight(901)
    root.scrollTop = 1
    await resolveNextRead('failed')
    expect(loadCalls).toHaveBeenCalledTimes(1)
    expect(hook.result.current.olderHistory.loadFailed).toBe(true)
    expect(hook.result.current.olderHistory.isAutoLoadEnabled).toBe(false)

    // Repeated upward wheel and key gestures must not retry a failed read or enter browsing.
    act(() => {
      hook.result.current.readerInput.scrollerProps.onWheel?.(wheelEvent(root, -40))
      hook.result.current.readerInput.scrollerProps.onKeyDown?.(keyEvent(root, 'ArrowUp'))
      hook.result.current.readerInput.scrollerProps.onKeyDown?.(keyEvent(root, 'PageUp'))
    })
    expect(loadCalls).toHaveBeenCalledTimes(1)
    expect(hook.result.current.olderHistory.loadFailed).toBe(true)
    expect(hook.result.current.retention.autoLoadHistory).toBe(false)
    expect(retainHistory).not.toHaveBeenCalled()

    // Explicit Retry clears the error, leaves end, and loads again.
    act(() => {
      hook.result.current.olderHistory.loadEarlierManually()
    })
    expect(loadCalls).toHaveBeenCalledTimes(2)
    expect(hook.result.current.retention.autoLoadHistory).toBe(true)
    setScrollHeight(1000)
    await resolveNextRead('applied')
    expect(hook.result.current.olderHistory.loadFailed).toBe(false)
    expect(hook.result.current.olderHistory.isAutoLoadEnabled).toBe(true)
  })

  it('loads one page on upward scroll at top when IntersectionObserver is unavailable', async () => {
    vi.stubGlobal('IntersectionObserver', undefined)
    const { root, setScrollHeight, loadCalls, retainHistory, hook, resolveNextRead } =
      renderAutoloadHarness()
    setScrollHeight(901)
    root.scrollTop = 1
    expect(loadCalls).toHaveBeenCalledTimes(0)
    expect(hook.result.current.olderHistory.isAutoLoadEnabled).toBe(false)

    // Paused fill does not load on upward scroll or enter browsing.
    hook.rerender({ pausesFill: true })
    act(() => {
      hook.result.current.readerInput.scrollerProps.onWheel?.(wheelEvent(root, -40))
    })
    expect(loadCalls).toHaveBeenCalledTimes(0)
    expect(hook.result.current.retention.autoLoadHistory).toBe(false)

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
    expect(hook.result.current.retention.autoLoadHistory).toBe(false)
    expect(retainHistory).not.toHaveBeenCalled()
  })

  it('cancels an in-flight short-page fill when selection pauses it without burning a fill page', async () => {
    const { hook, loadCalls, resolveNextRead } = renderAutoloadHarness()
    expect(loadCalls).toHaveBeenCalledTimes(1)
    expect(loadCalls.mock.calls[0]?.[0]?.shouldStop).toBeTypeOf('function')

    // Reader selects while the first fill page is in flight: shouldStop cancels it and refunds its slot.
    hook.rerender({ pausesFill: true })
    await resolveNextRead('applied')
    expect(loadCalls).toHaveBeenCalledTimes(1)

    hook.rerender({ pausesFill: false })
    for (let page = 0; page < 4; page++) {
      await resolveNextRead('applied')
    }
    expect(loadCalls).toHaveBeenCalledTimes(5)
    expect(hook.result.current.olderHistory.isAutoLoadEnabled).toBe(false)

    // Manual loads are never canceled by selection.
    act(() => hook.result.current.olderHistory.loadEarlierManually())
    expect(loadCalls.mock.calls[5]).toEqual([])
  })

  it('cancels an in-flight fill on live DOM selection before pausesFill rerenders, ignoring outside selections', async () => {
    const { root, loadCalls, pendingReads, resolveNextRead } = renderAutoloadHarness()
    const inside = document.createElement('span')
    inside.textContent = 'selected text'
    root.appendChild(inside)
    const outside = document.createElement('span')
    outside.textContent = 'outside text'
    document.body.appendChild(outside)
    const select = (node: Node) => {
      const range = document.createRange()
      range.selectNodeContents(node)
      const selection = document.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
    }
    try {
      // Selection outside the transcript does not cancel the read.
      expect(loadCalls).toHaveBeenCalledTimes(1)
      select(outside)
      await resolveNextRead('applied')
      expect(loadCalls).toHaveBeenCalledTimes(2)

      // Selection inside the transcript cancels synchronously even before pausesFill rerenders.
      select(inside)
      expect(pendingReads[0]?.shouldStop?.()).toBe(true)
      await resolveNextRead('applied')
      act(() => {
        document.getSelection()?.removeAllRanges()
      })

      // Refunded slot: 1 applied + 3 more applied reach the 4-page cap (total 5 calls incl. canceled).
      for (let page = 0; page < 3; page++) {
        await resolveNextRead('applied')
      }
      expect(loadCalls).toHaveBeenCalledTimes(5)
    } finally {
      document.getSelection()?.removeAllRanges()
      outside.remove()
    }
  })
})
