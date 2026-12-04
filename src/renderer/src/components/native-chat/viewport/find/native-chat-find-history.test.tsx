// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { useCallback, useContext, useRef } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import {
  NativeChatToolRunWindowContext,
  NativeChatToolRunWindowProvider
} from '../../tools/runs/native-chat-tool-run-window-context'
import { useNativeChatOlderHistoryAutoload } from '../history/use-native-chat-older-history-autoload'
import { useNativeChatReaderScrollInput } from '../scroll/native-chat-reader-scroll-input'
import { useNativeChatTranscriptScroll } from '../scroll/use-native-chat-transcript-scroll'
import { NativeChatFindLayoutAnchor } from './NativeChatFindLayoutAnchor'

const callbacks: (() => void)[] = []

class InRangeObserver {
  constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
    callbacks.push(() => callback([{ isIntersecting: true }]))
  }

  observe(): void {}
  disconnect(): void {}
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  callbacks.length = 0
})

function mount(scrollHeight: number, botChat = true) {
  vi.stubGlobal('IntersectionObserver', InRangeObserver)
  const loadEarlier = vi.fn(async () => 'applied' as const)
  const leaveEnd = vi.fn()
  const restoreAnchor = vi.fn()
  const scrollToEnd = vi.fn()
  function Transcript() {
    const scrollRef = useRef<HTMLDivElement | null>(null)
    const transcript = useRef<HTMLDivElement>(null)
    const { findActive } = useContext(NativeChatToolRunWindowContext)
    const history = useNativeChatOlderHistoryAutoload({
      scrollRef,
      historyKey: 'bot-home',
      pauseWhileFinding: botChat,
      isVisible: true,
      hasMore: true,
      loadEarlier,
      loadingEarlier: false
    })
    const scroll = useNativeChatTranscriptScroll({
      scrollRef,
      contentRef: transcript,
      itemCount: findActive ? 3 : 2,
      isWorking: false,
      showsTailRow: false,
      isVisible: true,
      alignToViewportTop: () => {},
      isAlignPending: () => false,
      scrollToEnd,
      restoreScrollOffset: () => {},
      consumeProgrammaticScroll: () => false,
      reconcileReaderScroll: () => {},
      onLeaveEnd: leaveEnd
    })
    const input = useNativeChatReaderScrollInput(scrollRef, {
      onReaderScroll: history.resumeAutoLoad,
      onLeaveEnd: scroll.readerLeavesEnd,
      onScrollGesture: scroll.forwardedGesture
    })
    const setScroller = useCallback((node: HTMLDivElement | null) => {
      scrollRef.current = node
      if (node) {
        Object.defineProperties(node, {
          scrollHeight: { value: scrollHeight },
          clientHeight: { value: 400 }
        })
        node.scrollTop = scrollHeight > 400 ? 480 : 0
      }
    }, [])
    return (
      <div data-native-chat-scroll="" ref={setScroller} {...input.scrollerProps}>
        <span ref={history.sentinelRef} />
        <NativeChatFindLayoutAnchor
          transcript={transcript}
          unfolded={findActive}
          isFollowingEnd={scroll.isFollowingEnd}
          restore={(id, offset) => {
            restoreAnchor(id, offset)
            scroll.readerLeavesEnd()
          }}
        >
          <div ref={transcript}>
            <div data-native-chat-row-key="first">A loaded update</div>
            <div style={{ overflowY: 'auto' }}>Nested update log</div>
            {findActive ? <div>A second loaded update</div> : null}
          </div>
        </NativeChatFindLayoutAnchor>
      </div>
    )
  }
  const tree = (isOpen: boolean, query: string) => (
    <NativeChatToolRunWindowProvider isVisible find={{ isOpen, query }}>
      <Transcript />
    </NativeChatToolRunWindowProvider>
  )
  const view = render(tree(false, ''))
  const scroller = view.getByRole('region')
  const row = view.getByText('A loaded update')
  vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 400))
  vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 400, 40))
  return {
    scroller,
    loadEarlier,
    leaveEnd,
    restoreAnchor,
    scrollToEnd,
    view,
    find: (open: boolean, query = '') => view.rerender(tree(open, query))
  }
}

it('suspends queued and new near-top paging until reader input after Find closes', async () => {
  const chat = mount(2200)
  const queued = callbacks[0]!
  chat.find(true)
  expect(chat.view.queryByText('A second loaded update')).toBeNull()
  chat.find(true, 'loaded')
  expect(chat.view.getByText('A second loaded update')).toBeDefined()
  await act(async () => queued())
  expect(chat.loadEarlier).not.toHaveBeenCalled()
  chat.find(false)
  expect(callbacks).toHaveLength(1)
  fireEvent.wheel(chat.scroller, { deltaY: -30 })
  await act(async () => queued())
  await act(async () => callbacks.at(-1)!())
  expect(chat.loadEarlier).toHaveBeenCalledTimes(1)
})

it('keeps the history observer armed during Find outside a bot chat', async () => {
  const chat = mount(2200, false)
  chat.find(true, 'loaded')
  await act(async () => callbacks[0]!())
  expect(chat.loadEarlier).toHaveBeenCalledOnce()
})

it('keeps a short page following and leaves its history sentinel idle through a passive open and close', async () => {
  const chat = mount(400)
  chat.find(true, 'retained query')
  chat.find(false)
  expect(chat.restoreAnchor).not.toHaveBeenCalled()
  expect(chat.leaveEnd).not.toHaveBeenCalled()
  expect(chat.scrollToEnd.mock.calls.length).toBeGreaterThan(1)
  await act(async () => callbacks[0]!())
  expect(chat.loadEarlier).not.toHaveBeenCalled()
})

it('resumes history paging only when a wheel gesture can reach the transcript', async () => {
  const chat = mount(2200)
  chat.find(true, 'loaded')
  chat.find(false)
  const log = chat.view.getByText('Nested update log')
  Object.defineProperties(log, {
    scrollHeight: { value: 300 },
    clientHeight: { value: 100 }
  })
  log.scrollTop = 40
  fireEvent.wheel(log, { deltaY: 30 })
  expect(callbacks).toHaveLength(1)
  expect(chat.loadEarlier).not.toHaveBeenCalled()

  log.scrollTop = 200
  fireEvent.wheel(log, { deltaY: 30 })
  expect(callbacks).toHaveLength(2)
  await act(async () => callbacks.at(-1)!())
  expect(chat.loadEarlier).toHaveBeenCalledTimes(1)
})
