// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { NativeChatMessageSlot } from '../../conversation/slots/native-chat-transcript-slots'
import type { NativeChatOlderPageResult } from '../history/native-chat-pagination'
import type { NativeChatRailItem } from '../rail/native-chat-message-rail-items'
import { useNativeChatReaderScrollInput } from '../scroll/native-chat-reader-scroll-input'
import {
  useNativeChatNavigation,
  useNativeChatNavigationRequest
} from './use-native-chat-transcript-navigation'

vi.mock('@/store', () => ({ useAppStore: { getState: () => ({ unifiedTabsByWorktree: {} }) } }))

const first: NativeChatMessage = {
  id: 'first',
  role: 'user',
  source: 'transcript',
  timestamp: null,
  blocks: []
}
const member = { ...first, id: 'folded-member' }
const older = { ...first, id: 'older' }
const fold: NativeChatMessageSlot = {
  kind: 'message',
  message: first,
  updates: [first, member],
  turnKey: undefined,
  activeTurnIsWorking: false,
  trailingRun: false,
  receipt: undefined,
  status: undefined,
  folded: false,
  drawsMessage: true,
  turnFolds: false,
  turnDiff: undefined,
  estimatedHeight: 24
}
const olderSlot = { ...fold, message: older, updates: undefined }
const beforePage = [fold]
const afterPage = [olderSlot, fold]
const railItem = (id: string, slotIndex: number | null): NativeChatRailItem => ({
  id,
  slotIndex,
  text: id,
  hasImages: false,
  timestamp: null
})

afterEach(cleanup)

function mountNavigation() {
  const page = Promise.withResolvers<NativeChatOlderPageResult>()
  const loadEarlier = vi.fn(() => page.promise)
  const land = vi.fn()
  const activate = vi.fn()
  const scrollToBottom = vi.fn()
  const noop = () => {}
  function Chat({
    memberMounted,
    historyLoaded
  }: {
    memberMounted: boolean
    historyLoaded: boolean
  }) {
    const scrollRef = useRef<HTMLDivElement>(null)
    const slots = historyLoaded ? afterPage : beforePage
    const request = useNativeChatNavigationRequest(slots)
    const foldedTick = railItem(member.id, historyLoaded ? 1 : 0)
    const olderTick = railItem(older.id, historyLoaded ? 0 : null)
    const navigation = useNativeChatNavigation({
      request,
      rail: { items: [olderTick, foldedTick], onActivate: activate },
      slots,
      waitingSlots: [],
      conversation: [],
      subagentRows: new Map(),
      roster: undefined,
      journalItems: undefined,
      subagentId: null,
      sessionKey: 'bot-home',
      transcriptKey: 'bot-home',
      session: { sessionId: null, readPhase: 'ready' },
      isVisible: true,
      loadEarlier,
      holdHistory: noop,
      releaseHistory: noop,
      scrollRef,
      scrollMessageToTop: land,
      readerLeavesEnd: noop,
      readerAtEnd: () => true,
      scrollToBottom
    })
    const reader = useNativeChatReaderScrollInput(scrollRef, {
      onReaderScroll: navigation.beginNavigation,
      onLeaveEnd: noop,
      onScrollGesture: noop
    })
    return (
      <>
        <button type="button" onClick={() => navigation.selectRailItem(foldedTick)}>
          Folded update
        </button>
        <button type="button" onClick={() => navigation.selectRailItem(olderTick)}>
          Older message
        </button>
        <button type="button" onClick={navigation.jumpToLatest}>
          Jump to Latest
        </button>
        <div ref={scrollRef} data-reveal-index={request.revealIndex} {...reader.scrollerProps}>
          <div data-native-chat-window="">
            {historyLoaded ? <div data-index="0">Loaded history</div> : null}
            <div data-index={historyLoaded ? 1 : 0}>
              {memberMounted ? (
                <div data-native-chat-bot-fold-member={member.id} tabIndex={-1}>
                  Folded member
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </>
    )
  }
  const view = render(<Chat memberMounted={false} historyLoaded={false} />)
  return {
    view,
    activate,
    land,
    loadEarlier,
    scrollToBottom,
    showMember: () => view.rerender(<Chat memberMounted historyLoaded={false} />),
    resolveHistory: () => {
      view.rerender(<Chat memberMounted historyLoaded />)
      page.resolve('applied')
    }
  }
}

it('supersedes a pending fold when an unloaded rail selection needs a history page', async () => {
  const chat = mountNavigation()
  fireEvent.click(chat.view.getByRole('button', { name: 'Folded update' }))
  fireEvent.click(chat.view.getByRole('button', { name: 'Older message' }))
  expect(chat.loadEarlier).toHaveBeenCalledOnce()
  expect(chat.view.getByRole('region').getAttribute('data-reveal-index')).toBe('-1')

  await act(async () => {
    chat.showMember()
  })
  expect(document.activeElement).not.toBe(chat.view.getByText('Folded member'))
  expect(chat.land).not.toHaveBeenCalled()

  await act(async () => chat.resolveHistory())
  await waitFor(() => expect(chat.activate).toHaveBeenCalledExactlyOnceWith(older.id))
  expect(chat.land).toHaveBeenCalledExactlyOnceWith(
    chat.view.getByText('Loaded history'),
    'start',
    undefined
  )
})

it.each(['Jump to Latest', 'transcript wheel'])('cancels a pending fold on %s', async (action) => {
  const chat = mountNavigation()
  fireEvent.click(chat.view.getByRole('button', { name: 'Folded update' }))
  if (action === 'Jump to Latest') {
    fireEvent.click(chat.view.getByRole('button', { name: action }))
    expect(chat.scrollToBottom).toHaveBeenCalledOnce()
  } else {
    fireEvent.wheel(chat.view.getByRole('region'), { deltaY: -30 })
  }
  expect(chat.view.getByRole('region').getAttribute('data-reveal-index')).toBe('-1')

  await act(async () => {
    chat.showMember()
  })
  expect(document.activeElement).not.toBe(chat.view.getByText('Folded member'))
  expect(chat.land).not.toHaveBeenCalled()
  expect(chat.activate).not.toHaveBeenCalled()
})
