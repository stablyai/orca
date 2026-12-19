// @vitest-environment happy-dom
import { runInNewContext } from 'node:vm'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import {
  targetBotLinkItem,
  useBotLinkItemTarget
} from '@/lib/agent-session/open/bot-link-item-target'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { NativeChatMessageSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { NativeChatVisualFrame } from '../../media/visuals/NativeChatVisualFrame'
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

afterEach(() => {
  cleanup()
  useBotLinkItemTarget.setState({ target: null, prompt: null })
})

const visual = { html: '', path: 'wheel.html', revision: 'wheel-test' }

type ChatState = {
  memberMounted: boolean
  historyLoaded: boolean
  transcript: string
  visible: boolean
}

function mountNavigation(withVisual = false) {
  const page = Promise.withResolvers<NativeChatOlderPageResult>()
  const loadEarlier = vi.fn(() => page.promise)
  const land = vi.fn()
  const activate = vi.fn()
  const scrollToBottom = vi.fn()
  const noop = () => {}
  function Chat({ memberMounted, historyLoaded, transcript, visible }: ChatState) {
    const scrollRef = useRef<HTMLDivElement>(null)
    const slots = historyLoaded ? afterPage : beforePage
    const request = useNativeChatNavigationRequest(slots, transcript, visible)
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
      transcriptKey: transcript,
      session: { sessionId: transcript, readPhase: 'ready' },
      isVisible: visible,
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
          {withVisual ? (
            <NativeChatVisualFrame
              document={visual}
              title="Inline visual"
              themeScope={scrollRef}
              onRetired={noop}
              onReaderGesture={reader.forwardedGesture}
            />
          ) : null}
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
  let state: ChatState = {
    memberMounted: false,
    historyLoaded: false,
    transcript: 'bot-home',
    visible: true
  }
  const tree = () => <Chat {...state} />
  const view = render(tree())
  const change = (next: Partial<ChatState>) => {
    state = { ...state, ...next }
    view.rerender(tree())
  }
  return {
    view,
    activate,
    land,
    loadEarlier,
    scrollToBottom,
    change,
    showMember: () => change({ memberMounted: true }),
    resolveHistory: () => {
      change({ memberMounted: true, historyLoaded: true })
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

it.each(['hide and show', 'reused transcript'])(
  'abandons the folded member requested before %s',
  async (transition) => {
    const chat = mountNavigation()
    fireEvent.click(chat.view.getByRole('button', { name: 'Folded update' }))
    await act(async () => {
      if (transition === 'hide and show') {
        chat.change({ visible: false })
        chat.showMember()
      } else {
        chat.change({ transcript: 'another-chat', memberMounted: true })
      }
    })
    expect(chat.view.getByRole('region').getAttribute('data-reveal-index')).toBe('-1')
    await act(async () => chat.change({ visible: true, transcript: 'bot-home' }))
    expect(chat.land).not.toHaveBeenCalled()
    expect(chat.activate).not.toHaveBeenCalled()
    expect(document.activeElement).not.toBe(chat.view.getByText('Folded member'))
  }
)

it('abandons the pending fold as soon as an item link starts paging', async () => {
  const chat = mountNavigation()
  fireEvent.click(chat.view.getByRole('button', { name: 'Folded update' }))
  await act(async () => {
    targetBotLinkItem('bot-home', older.id)
    chat.showMember()
  })
  expect(chat.loadEarlier).toHaveBeenCalledOnce()
  expect(chat.view.getByRole('region').getAttribute('data-reveal-index')).toBe('-1')
  expect(chat.land).not.toHaveBeenCalled()

  await act(async () => chat.resolveHistory())
  await waitFor(() => expect(chat.activate).toHaveBeenCalledExactlyOnceWith(older.id))
})

it('keeps the folded jump when the visual consumes the wheel', async () => {
  const chat = mountNavigation(true)
  fireEvent.click(chat.view.getByRole('button', { name: 'Folded update' }))
  const frame = chat.view.getByTitle('Inline visual')
  if (!(frame instanceof HTMLIFrameElement) || !frame.contentWindow || !frame.contentDocument) {
    throw new Error('The inline frame is unavailable')
  }
  const child = frame.contentWindow
  const document = frame.contentDocument
  const init = frame.srcdoc.match(/<script(?:\s+nonce="[^"]+")?>([\s\S]*?)<\/script>/)?.[1]
  if (!init) {
    throw new Error('The visual bootstrap is missing')
  }
  // Run the shipped frame script in the DOM test and relay its messages through the real frame listener.
  runInNewContext(init, {
    document,
    setTimeout,
    window: {
      addEventListener: child.addEventListener.bind(child),
      getComputedStyle: child.getComputedStyle.bind(child),
      parent: {
        postMessage: (data: unknown) =>
          window.dispatchEvent(new MessageEvent('message', { source: child, data }))
      }
    }
  })
  const inner = document.createElement('div')
  inner.style.overflowY = 'auto'
  Object.defineProperties(inner, {
    scrollHeight: { value: 300 },
    clientHeight: { value: 100 }
  })
  document.body.append(inner)
  const wheel = async () => {
    await act(async () => {
      fireEvent.wheel(inner, { deltaY: 30 })
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
  const transcript = chat.view.getByRole('region')
  inner.scrollTop = 40
  await wheel()
  expect(transcript.getAttribute('data-reveal-index')).toBe('0')
  expect(chat.loadEarlier).not.toHaveBeenCalled()

  inner.scrollTop = 200
  inner.style.overscrollBehaviorY = 'contain'
  await wheel()
  expect(transcript.getAttribute('data-reveal-index')).toBe('0')

  inner.style.overscrollBehaviorY = 'auto'
  await wheel()
  expect(transcript.getAttribute('data-reveal-index')).toBe('-1')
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

  const view = render(<WindowChat inOlderWindow={true} liveLoaded={false} />)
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
  view.rerender(<WindowChat inOlderWindow={false} liveLoaded={true} />)
  await waitFor(() =>
    expect(view.container.firstElementChild?.getAttribute('data-reveal-index')).toBe('0')
  )
  expect(onFailed).not.toHaveBeenCalled()
})
