// @vitest-environment happy-dom
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import type { NativeChatMessageSlot } from '../../conversation/slots/native-chat-transcript-slots'
import type { NativeChatOlderPageResult } from '@/runtime/native-chat/session-read/native-chat-pagination'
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

afterEach(cleanup)

it('waits for live transcript commit after returnToLive before paging a bounded revealItem', async () => {
  const windowLoadEarlier = vi.fn(async (): Promise<NativeChatOlderPageResult> => 'superseded')
  const livePage = Promise.withResolvers<NativeChatOlderPageResult>()
  const liveLoadEarlier = vi.fn(() => livePage.promise)
  const onFailed = vi.fn()
  const onFindFailed = vi.fn()
  const returnToLive = vi.fn()
  const land = vi.fn()
  const noop = () => {}
  let latestReveal: ((id: string, failed?: () => void, maxPages?: number) => void) | undefined

  function WindowChat({
    inOlderWindow,
    liveLoaded
  }: {
    inOlderWindow: boolean
    liveLoaded: boolean
  }) {
    const scrollRef = useRef<HTMLDivElement>(null)
    const slots = inOlderWindow ? [] : liveLoaded ? afterPage : beforePage
    const request = useNativeChatNavigationRequest(slots, 'live-return-chat', true)
    const navigation = useNativeChatNavigation({
      request,
      rail: { items: [], onActivate: noop },
      slots,
      waitingSlots: [],
      conversation: [],
      subagentRows: new Map(),
      roster: undefined,
      journalItems: undefined,
      subagentId: null,
      transcriptKey: 'live-return-chat',
      session: {
        sessionId: 'live-return-chat',
        readPhase: 'ready',
        ...(inOlderWindow ? { returnToLive } : {})
      },
      catchUp: null,
      isVisible: true,
      loadEarlier: inOlderWindow ? windowLoadEarlier : liveLoadEarlier,
      holdHistory: noop,
      releaseHistory: noop,
      scrollRef,
      scrollMessageToTop: land,
      readerLeavesEnd: noop,
      readerAtEnd: () => true,
      scrollToBottom: noop
    })
    latestReveal = navigation.revealItem
    return (
      <div ref={scrollRef} data-reveal-index={request.revealIndex}>
        {slots.map((slot) => (
          <div key={slot.message.id}>{slot.message.id}</div>
        ))}
      </div>
    )
  }

  const view = render(<WindowChat inOlderWindow liveLoaded={false} />)
  // Zero-page Find stays synchronous and never calls returnToLive.
  act(() => {
    latestReveal?.('older', onFindFailed, 0)
  })
  expect(returnToLive).not.toHaveBeenCalled()
  await waitFor(() => expect(onFindFailed).toHaveBeenCalledOnce())

  // Bounded annotation reveal exits the older window and waits for live commit before paging.
  act(() => {
    latestReveal?.('older', onFailed, 10)
  })
  expect(returnToLive).toHaveBeenCalledOnce()
  expect(windowLoadEarlier).not.toHaveBeenCalled()
  expect(onFailed).not.toHaveBeenCalled()

  // Live transcript commits with live loader; now bounded jump pages live history and lands.
  view.rerender(<WindowChat inOlderWindow={false} liveLoaded={false} />)
  await waitFor(() => expect(liveLoadEarlier).toHaveBeenCalledOnce())
  expect(onFailed).not.toHaveBeenCalled()

  livePage.resolve('applied')
  view.rerender(<WindowChat inOlderWindow={false} liveLoaded />)
  await waitFor(() =>
    expect(view.container.firstElementChild?.getAttribute('data-reveal-index')).toBe('0')
  )
  expect(onFailed).not.toHaveBeenCalled()
})
