// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { useCallback, useImperativeHandle, useRef } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { NativeChatSurface, NativeChatSurfaceFindBar } from '../../NativeChatSurface'
import {
  NativeChatViewTabContext,
  releaseNativeChatViewTabs,
  writeNativeChatViewMemory
} from '../../pane/ownership/native-chat-view-memory'
import {
  useNativeChatSurface,
  type NativeChatSurfaceTranscript
} from '../../use-native-chat-surface'
import { NativeChatToolRunWindowProvider } from '../../tools/runs/native-chat-tool-run-window-context'
import { useNativeChatOlderHistoryAutoload } from '../history/use-native-chat-older-history-autoload'
import { useNativeChatReaderScrollInput } from '../scroll/native-chat-reader-scroll-input'

vi.mock('@/store', async () => {
  const { create } = await import('zustand')
  return { useAppStore: create(() => ({ unifiedTabsByWorktree: {}, keybindings: {} })) }
})

const A = { tabId: 'tab-a', worktreeId: 'worktree', conversation: 'session-a' }
const B = { tabId: 'tab-b', worktreeId: 'worktree', conversation: 'session-b' }
const noop = () => {}

afterEach(() => {
  cleanup()
  releaseNativeChatViewTabs([A.tabId, B.tabId])
  vi.restoreAllMocks()
})

function mountSurface(queryA: string | null, initialTab = B) {
  useAppStore.setState({
    unifiedTabsByWorktree: {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: view memory checks only the tab id.
      worktree: [{ id: A.tabId }, { id: B.tabId }] as Tab[]
    }
  })
  for (const [tab, query] of [
    [A, queryA],
    [B, 'beta']
  ] as const) {
    if (query !== null) {
      writeNativeChatViewMemory(tab, 'find-open', true)
      writeNativeChatViewMemory(tab, 'find-query', query)
    }
  }
  vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, -500, 30, 12))
  const leaveEnd = vi.fn()
  const loadEarlier = vi.fn(async () => 'applied' as const)
  function Transcript({
    tab,
    listRef
  }: {
    tab: typeof A
    listRef: React.RefObject<NativeChatSurfaceTranscript | null>
  }) {
    const scrollRef = useRef<HTMLDivElement | null>(null)
    const history = useNativeChatOlderHistoryAutoload({
      scrollRef,
      historyKey: tab.conversation,
      pauseWhileFinding: true,
      isVisible: true,
      hasMore: true,
      loadingEarlier: false,
      loadEarlier
    })
    const reader = useNativeChatReaderScrollInput(scrollRef, {
      onReaderScroll: history.resumeAutoLoad,
      onLeaveEnd: leaveEnd,
      onScrollGesture: noop
    })
    useImperativeHandle(listRef, () => ({ revealFindMatch: reader.revealFindMatch }), [
      reader.revealFindMatch
    ])
    const connectScroller = useCallback((node: HTMLDivElement | null) => {
      scrollRef.current = node
      if (node) {
        Object.defineProperties(node, {
          scrollHeight: { value: 1200 },
          clientHeight: { value: 400 }
        })
        node.getBoundingClientRect = () => new DOMRect(0, 0, 400, 400)
        node.scrollTop = 800
      }
    }, [])
    return (
      <div data-native-chat-scroll="" ref={connectScroller} {...reader.scrollerProps}>
        <span ref={history.sentinelRef} />
        <div data-native-chat-transcript-column="">
          <div key={tab.tabId} data-native-chat-row-key="shared-fold">
            <button type="button" data-native-chat-bot-fold-toggle="">
              {tab.tabId} fold
            </button>
            <p>alpha beta beta revised</p>
          </div>
        </div>
      </div>
    )
  }
  function Surface({ tab }: { tab: typeof A }) {
    const composerRef = useRef(null)
    const transcriptRef = useRef<NativeChatSurfaceTranscript | null>(null)
    const surface = useNativeChatSurface({
      tabId: tab.tabId,
      sessionId: tab.conversation,
      composerRef,
      transcriptRef,
      fileLinkContext: null,
      isVisible: true,
      isFocusedGroup: false,
      composerReady: true,
      conversationShown: true
    })
    return (
      <NativeChatSurface surface={surface} working={false}>
        <button type="button" onClick={() => surface.find.open?.()}>
          Open Find
        </button>
        <NativeChatToolRunWindowProvider isVisible find={surface.find}>
          <NativeChatSurfaceFindBar surface={surface} isVisible />
          <Transcript tab={tab} listRef={transcriptRef} />
        </NativeChatToolRunWindowProvider>
      </NativeChatSurface>
    )
  }
  const tree = (tab: typeof A) => (
    <NativeChatViewTabContext value={tab}>
      <Surface tab={tab} />
    </NativeChatViewTabContext>
  )
  const view = render(tree(initialTab))
  return { view, leaveEnd, loadEarlier, switchTo: (tab: typeof A) => view.rerender(tree(tab)) }
}

it.each(['alpha', '  ', 'beta'])(
  'restores the kept match without scrolling a reused surface from query %j',
  (sourceQuery) => {
    const chat = mountSurface(sourceQuery)
    const scroll = chat.view.getByRole('region')
    const search = () => chat.view.getByRole('search').textContent
    expect(search()).toContain('2/2')
    fireEvent.click(chat.view.getByRole('button', { name: 'Previous match' }))
    expect(search()).toContain('1/2')
    expect(chat.leaveEnd).toHaveBeenCalledOnce()
    chat.leaveEnd.mockClear()
    scroll.scrollTop = 800

    chat.switchTo(A)
    chat.switchTo(B)
    expect(chat.view.getByRole('region')).toBe(scroll)
    expect(scroll.scrollTop).toBe(800)
    expect(chat.leaveEnd).not.toHaveBeenCalled()
    expect(chat.loadEarlier).not.toHaveBeenCalled()
    expect(search()).toContain('1/2')

    fireEvent.change(chat.view.getByRole('textbox', { name: 'Find in chat' }), {
      target: { value: 'revised' }
    })
    expect(search()).toContain('1/1')
    expect(chat.leaveEnd).toHaveBeenCalledOnce()
    expect(scroll.scrollTop).toBeLessThan(800)
  }
)

it('does not carry a source fold focus target into another tab', async () => {
  const chat = mountSurface(null, A)
  chat.view.getByRole('button', { name: 'tab-a fold' }).focus()
  fireEvent.click(chat.view.getByRole('button', { name: 'Open Find' }))
  chat.switchTo(B)
  const input = chat.view.getByRole('textbox', { name: 'Find in chat' })
  input.focus()
  fireEvent.keyDown(input, { key: 'Escape' })
  await act(async () => {
    await new Promise((resolve) => requestAnimationFrame(resolve))
  })
  expect(document.activeElement).toBe(
    chat.view.getByRole('region').closest('[data-native-chat-root]')
  )
})
