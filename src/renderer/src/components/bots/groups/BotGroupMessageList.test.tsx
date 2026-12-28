// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createProgrammaticScrollMarks } from '@/lib/list-interaction/virtualized-scrolling/programmatic-scroll-marks'
import type { BotGroupRoomRow } from '#shared/bots/groups/bot-group-room-order'
import type * as ScrollMarginModule from '../../native-chat/viewport/virtualization/use-native-chat-scroll-margin'
import { BotGroupMessageList } from './BotGroupMessageList'
import type { BotGroupRoomLinks } from './use-bot-group-room-links'
import type { BotGroupTranscriptRows } from './bot-group-transcript-rows'

type ShouldAdjustFn = (
  item: { key: string | number; start: number; end: number },
  delta: number,
  instance: {
    options: object
    scrollElement: HTMLDivElement | null
    scrollOffset: number | null
    _holdOffset: number
    elementsCache: Map<string | number, Element>
    measurementsCache: { size: number }[]
    itemSizeCache: Map<string | number, number>
    scrollDirection: 'forward' | 'backward' | null
    indexFromElement: (element: Element) => number
  }
) => boolean

const virtualizerState = vi.hoisted(
  (): {
    totalSize: number
    shouldAdjust: ShouldAdjustFn | null
  } => ({
    totalSize: 1000,
    shouldAdjust: null
  })
)

vi.mock('@/lib/list-interaction/use-windowed-command-virtualizer', () => ({
  useWindowedVirtualizer: (_options: unknown, shouldAdjust: ShouldAdjustFn) => {
    virtualizerState.shouldAdjust = shouldAdjust
    return {
      virtualizer: {
        scrollElement: null,
        scrollOffset: 0,
        getVirtualItemForOffset: () => null,
        getOffsetForIndex: () => null
      },
      virtualItems: [],
      totalSize: virtualizerState.totalSize
    }
  }
}))
vi.mock('../../native-chat/messages/rows/NativeChatMessageRow', () => ({ MessageRow: () => null }))
vi.mock('./BotGroupPeerRequestLine', () => ({ BotGroupPeerRequestLine: () => null }))
vi.mock('./BotGroupTurn', () => ({ BotGroupTurn: () => null }))
vi.mock('./BotGroupRemoteAsk', () => ({ BotGroupRemoteAsk: () => null }))
vi.mock('../../native-chat/viewport/virtualization/use-native-chat-row-measure', () => ({
  useNativeChatRowMeasure: () => () => {}
}))
vi.mock('../../native-chat/viewport/virtualization/use-native-chat-scroll-margin', async () => {
  const actual = await vi.importActual<typeof ScrollMarginModule>(
    '../../native-chat/viewport/virtualization/use-native-chat-scroll-margin'
  )
  return {
    ...actual,
    useNativeChatScrollMargin: () => ({ scrollMargin: 0, sizerRef: () => {} })
  }
})

afterEach(() => {
  cleanup()
  virtualizerState.totalSize = 1000
  virtualizerState.shouldAdjust = null
})

function makeScroller(initial: { scrollTop: number; scrollHeight: number; clientHeight: number }) {
  let scrollTop = initial.scrollTop
  const element = document.createElement('div')
  Object.defineProperty(element, 'scrollTop', {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = Math.max(0, Math.min(value, initial.scrollHeight - initial.clientHeight))
    }
  })
  Object.defineProperty(element, 'scrollHeight', {
    configurable: true,
    get: () => initial.scrollHeight
  })
  Object.defineProperty(element, 'clientHeight', {
    configurable: true,
    get: () => initial.clientHeight
  })
  return { element, getScrollTop: () => scrollTop }
}

const messages: readonly BotGroupRoomRow[] = []
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: list does not read links with zero rows.
const roomLinks = {} as BotGroupRoomLinks
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: list does not read rows with zero rows.
const roomRows = {} as BotGroupTranscriptRows

it('re-pins to the end when totalSize changes while following, and skips scroll anchoring while following or with an unseen write', () => {
  const scroller = makeScroller({ scrollTop: 200, scrollHeight: 1600, clientHeight: 600 })
  let following = true
  const recordApplicationGeometry = vi.fn()
  const repinIfFollowing = vi.fn(() => {
    if (following) {
      scroller.element.scrollTop = scroller.element.scrollHeight
    }
  })
  const renderList = () => (
    <BotGroupMessageList
      messages={messages}
      hostId="local"
      groupId="group-1"
      threadId={undefined}
      tabId="tab-1"
      isVisible
      findActive={false}
      scrollRef={{ current: scroller.element }}
      programmaticScrollMarks={createProgrammaticScrollMarks()}
      readerAtEnd={() => following}
      isFollowingEnd={() => following}
      leaveEnd={vi.fn()}
      showLatest={null}
      repinIfFollowing={repinIfFollowing}
      recordApplicationGeometry={recordApplicationGeometry}
      ownerRows={new Map()}
      roomContext={null}
      fileContexts={new Map()}
      roomLinks={roomLinks}
      roomRows={roomRows}
      sessions={new Map()}
      onStop={vi.fn()}
      onReply={vi.fn()}
      revealRef={{ current: null }}
      scrollMessageToTop={vi.fn()}
      unaskedOwnerIds={new Set()}
    />
  )

  const view = render(renderList())
  expect(repinIfFollowing).toHaveBeenCalledTimes(1)
  expect(scroller.getScrollTop()).toBe(1000)

  const makeInstance = (scrollOffset: number) => ({
    options: {},
    scrollElement: scroller.element,
    scrollOffset,
    _holdOffset: 0,
    elementsCache: new Map<string | number, Element>(),
    measurementsCache: [],
    itemSizeCache: new Map<string | number, number>([['m1', 120]]),
    scrollDirection: 'forward' as const,
    indexFromElement: () => -1
  })

  expect(
    virtualizerState.shouldAdjust?.({ key: 'm1', start: 0, end: 200 }, 80, makeInstance(1000))
  ).toBe(false)

  // Once detached, unseen DOM writes skip adjustment; aligned offsets adjust as usual.
  following = false
  scroller.element.scrollTop = 300
  virtualizerState.totalSize = 1400
  view.rerender(renderList())
  expect(repinIfFollowing).toHaveBeenCalledTimes(1)
  expect(scroller.getScrollTop()).toBe(300)
  expect(
    virtualizerState.shouldAdjust?.({ key: 'm1', start: 0, end: 200 }, 80, makeInstance(500))
  ).toBe(false)
  expect(
    virtualizerState.shouldAdjust?.({ key: 'm1', start: 0, end: 200 }, 80, makeInstance(300))
  ).toBe(true)

  // Re-following and growing totalSize re-pins again.
  following = true
  scroller.element.scrollTop = 500
  virtualizerState.totalSize = 1800
  view.rerender(renderList())
  expect(repinIfFollowing).toHaveBeenCalledTimes(2)
  expect(scroller.getScrollTop()).toBe(1000)
})
