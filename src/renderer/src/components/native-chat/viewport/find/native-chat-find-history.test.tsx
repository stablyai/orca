// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { useCallback, useContext, useRef } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import {
  NativeChatToolRunWindowContext,
  NativeChatToolRunWindowProvider
} from '../../tools/runs/native-chat-tool-run-window-context'
import { useNativeChatOlderHistoryAutoload } from '../history/use-native-chat-older-history-autoload'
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

function mount(scrollHeight: number) {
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
      <div data-native-chat-scroll="" ref={setScroller} role="region">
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

it('keeps the history observer armed during Bot Chat Find', async () => {
  const chat = mount(2200)
  chat.find(true, 'loaded')
  await act(async () => callbacks[0]!())
  expect(chat.loadEarlier).toHaveBeenCalledOnce()
})

it('keeps a short page following through a passive open and close', () => {
  const chat = mount(400)
  chat.find(true, 'retained query')
  chat.find(false)
  expect(chat.restoreAnchor).not.toHaveBeenCalled()
  expect(chat.leaveEnd).not.toHaveBeenCalled()
  expect(chat.scrollToEnd.mock.calls.length).toBeGreaterThan(1)
})
