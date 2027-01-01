// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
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

type ReadingAnchor = { atEnd: true } | { atEnd: false; row: string; offsetInRow: number }

const virtualizerState = vi.hoisted(
  (): {
    totalSize: number
    shouldAdjust: ShouldAdjustFn | null
    scrollElement: HTMLDivElement | null
    rowStarts: number[]
    virtualItemForOffset: ((offset: number) => { index: number; start: number } | null) | null
    savedAnchor: ReadingAnchor | undefined
    writeAnchor: ReturnType<typeof vi.fn>
  } => ({
    totalSize: 1000,
    shouldAdjust: null,
    scrollElement: null,
    rowStarts: [],
    virtualItemForOffset: null,
    savedAnchor: undefined,
    writeAnchor: vi.fn()
  })
)

vi.mock('../../native-chat/pane/ownership/native-chat-view-memory', () => ({
  useNativeChatViewMemory: () => ({
    saved: virtualizerState.savedAnchor,
    write: virtualizerState.writeAnchor
  })
}))

vi.mock('@/lib/list-interaction/use-windowed-command-virtualizer', () => ({
  useWindowedVirtualizer: (_options: unknown, shouldAdjust: ShouldAdjustFn) => {
    virtualizerState.shouldAdjust = shouldAdjust
    return {
      virtualizer: {
        scrollElement: virtualizerState.scrollElement,
        scrollOffset: 0,
        measurementsCache: virtualizerState.rowStarts.map((start) => ({ start })),
        getVirtualItemForOffset: (offset: number) =>
          virtualizerState.virtualItemForOffset?.(offset) ?? null,
        getOffsetForIndex: (index: number) => {
          const start = virtualizerState.rowStarts[index]
          if (start === undefined) {
            return null
          }
          const el = virtualizerState.scrollElement
          const max = el ? Math.max(0, el.scrollHeight - el.clientHeight) : start
          return [Math.min(start, max), 'start']
        }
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

const originalResizeObserver = globalThis.ResizeObserver

afterEach(() => {
  cleanup()
  virtualizerState.totalSize = 1000
  virtualizerState.shouldAdjust = null
  virtualizerState.scrollElement = null
  virtualizerState.rowStarts = []
  virtualizerState.virtualItemForOffset = null
  virtualizerState.savedAnchor = undefined
  virtualizerState.writeAnchor.mockReset()
  globalThis.ResizeObserver = originalResizeObserver
})

function makeScroller(initial: { scrollTop: number; scrollHeight: number; clientHeight: number }) {
  let scrollTop = initial.scrollTop
  let scrollHeight = initial.scrollHeight
  const element = document.createElement('div')
  Object.defineProperty(element, 'scrollTop', {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = Math.max(0, Math.min(value, Math.max(0, scrollHeight - initial.clientHeight)))
    }
  })
  Object.defineProperty(element, 'scrollHeight', {
    configurable: true,
    get: () => scrollHeight
  })
  Object.defineProperty(element, 'clientHeight', {
    configurable: true,
    get: () => initial.clientHeight
  })
  return {
    element,
    getScrollTop: () => scrollTop,
    setScrollHeight: (value: number) => {
      scrollHeight = value
    }
  }
}

function makeRoomRow(id: string, sequence: number): BotGroupRoomRow {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: restore logic reads only id and sequence.
  return { id, sequence } as BotGroupRoomRow
}

function stubResizeObserver() {
  const callbacks = new Set<ResizeObserverCallback>()
  class FakeResizeObserver {
    private readonly callback: ResizeObserverCallback
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback
      callbacks.add(callback)
    }
    observe() {}
    unobserve() {}
    disconnect() {
      callbacks.delete(this.callback)
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal ResizeObserver stub for layout-growth tests.
  globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver
  return {
    fire: () => {
      for (const callback of callbacks) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: callback ignores entries and observer args.
        callback([], {} as ResizeObserver)
      }
    },
    activeCount: () => callbacks.size
  }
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
      members={[]}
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

function renderRestoreHarness({
  rows,
  scroller,
  cancelRestoreRef,
  followingRef,
  leaveEnd = vi.fn(() => {
    followingRef.current = false
  }),
  repinIfFollowing = vi.fn()
}: {
  rows: readonly BotGroupRoomRow[]
  scroller: ReturnType<typeof makeScroller>
  cancelRestoreRef?: React.RefObject<(() => void) | null>
  followingRef: { current: boolean }
  leaveEnd?: () => void
  repinIfFollowing?: () => void
}) {
  return (
    <BotGroupMessageList
      messages={rows}
      members={[]}
      hostId="local"
      groupId="group-1"
      threadId={undefined}
      tabId="tab-1"
      isVisible
      findActive={false}
      scrollRef={{ current: scroller.element }}
      programmaticScrollMarks={createProgrammaticScrollMarks()}
      readerAtEnd={() => followingRef.current}
      isFollowingEnd={() => followingRef.current}
      leaveEnd={leaveEnd}
      showLatest={null}
      repinIfFollowing={repinIfFollowing}
      recordApplicationGeometry={vi.fn()}
      ownerRows={new Map()}
      roomContext={null}
      fileContexts={new Map()}
      roomLinks={roomLinks}
      roomRows={roomRows}
      sessions={new Map()}
      onStop={vi.fn()}
      onReply={vi.fn()}
      revealRef={{ current: null }}
      cancelRestoreRef={cancelRestoreRef}
      scrollMessageToTop={vi.fn()}
      unaskedOwnerIds={new Set()}
    />
  )
}

it('keeps a clamped saved reading position pending until growth reaches the target and ignores clamped scroll events', () => {
  const observer = stubResizeObserver()
  const scroller = makeScroller({ scrollTop: 0, scrollHeight: 900, clientHeight: 600 })
  const rows = [makeRoomRow('m1', 1), makeRoomRow('m2', 2)]
  const saved: ReadingAnchor = { atEnd: false, row: 'm2@2', offsetInRow: 900 }
  virtualizerState.scrollElement = scroller.element
  virtualizerState.rowStarts = [0, 400]
  virtualizerState.savedAnchor = saved
  virtualizerState.virtualItemForOffset = () => ({ index: 0, start: 0 })

  const followingRef = { current: true }
  const view = render(renderRestoreHarness({ rows, scroller, followingRef }))

  // Unclamped target is 400 + 900 = 1300; initially clamped to 300.
  expect(scroller.getScrollTop()).toBe(300)
  expect(followingRef.current).toBe(false)
  expect(observer.activeCount()).toBe(1)

  // Clamped scroll event while pending must not overwrite the saved anchor.
  scroller.element.dispatchEvent(new Event('scroll'))
  scroller.setScrollHeight(1400)
  act(() => {
    observer.fire()
  })
  expect(scroller.getScrollTop()).toBe(800)
  expect(observer.activeCount()).toBe(1)
  scroller.element.dispatchEvent(new Event('scroll'))

  // Once the visual grows tall enough, restore completes at 1300 and disconnects the observer.
  scroller.setScrollHeight(2000)
  act(() => {
    observer.fire()
  })
  expect(scroller.getScrollTop()).toBe(1300)
  expect(observer.activeCount()).toBe(0)

  view.unmount()
  expect(virtualizerState.writeAnchor).toHaveBeenLastCalledWith(saved)
})

it('uses unclamped row start for completion and preserves the saved anchor if unmounted while still clamped', () => {
  const observer = stubResizeObserver()
  const scroller = makeScroller({ scrollTop: 0, scrollHeight: 900, clientHeight: 600 })
  const rows = [makeRoomRow('m1', 1), makeRoomRow('m2', 2)]
  // getOffsetForIndex would clamp row start 500 to maxScrollTop 300; target must remain 500.
  const saved: ReadingAnchor = { atEnd: false, row: 'm2@2', offsetInRow: 0 }
  virtualizerState.scrollElement = scroller.element
  virtualizerState.rowStarts = [0, 500]
  virtualizerState.savedAnchor = saved
  virtualizerState.virtualItemForOffset = () => ({ index: 0, start: 0 })

  const view = render(renderRestoreHarness({ rows, scroller, followingRef: { current: true } }))
  expect(scroller.getScrollTop()).toBe(300)
  expect(observer.activeCount()).toBe(1)

  scroller.element.dispatchEvent(new Event('scroll'))
  view.unmount()
  expect(observer.activeCount()).toBe(0)
  expect(virtualizerState.writeAnchor).toHaveBeenLastCalledWith(saved)
})

it('cancels a pending clamped restore when the reader scrolls so later growth does not override them', () => {
  const observer = stubResizeObserver()
  const scroller = makeScroller({ scrollTop: 0, scrollHeight: 900, clientHeight: 600 })
  const rows = [makeRoomRow('m1', 1), makeRoomRow('m2', 2)]
  virtualizerState.scrollElement = scroller.element
  virtualizerState.rowStarts = [0, 400]
  virtualizerState.savedAnchor = { atEnd: false, row: 'm2@2', offsetInRow: 900 }
  virtualizerState.virtualItemForOffset = (offset) => ({
    index: 0,
    start: Math.max(0, offset - 50)
  })

  const cancelRestoreRef: React.RefObject<(() => void) | null> = { current: null }
  const view = render(
    renderRestoreHarness({
      rows,
      scroller,
      cancelRestoreRef,
      followingRef: { current: true }
    })
  )
  expect(scroller.getScrollTop()).toBe(300)
  expect(observer.activeCount()).toBe(1)

  cancelRestoreRef.current?.()
  expect(observer.activeCount()).toBe(0)

  scroller.element.scrollTop = 120
  scroller.element.dispatchEvent(new Event('scroll'))
  scroller.setScrollHeight(2000)
  act(() => {
    observer.fire()
  })
  expect(scroller.getScrollTop()).toBe(120)

  view.unmount()
  expect(virtualizerState.writeAnchor).toHaveBeenLastCalledWith({
    atEnd: false,
    row: 'm1@1',
    offsetInRow: 50
  })
})

it('cancelling a pending restore before jumping to latest keeps following through later growth', () => {
  const observer = stubResizeObserver()
  const scroller = makeScroller({ scrollTop: 0, scrollHeight: 900, clientHeight: 600 })
  const rows = [makeRoomRow('m1', 1), makeRoomRow('m2', 2)]
  virtualizerState.scrollElement = scroller.element
  virtualizerState.rowStarts = [0, 400]
  virtualizerState.savedAnchor = { atEnd: false, row: 'm2@2', offsetInRow: 900 }
  virtualizerState.virtualItemForOffset = () => ({ index: 0, start: 0 })

  const followingRef = { current: true }
  const leaveEnd = vi.fn(() => {
    followingRef.current = false
  })
  const repinIfFollowing = vi.fn(() => {
    if (followingRef.current) {
      scroller.element.scrollTop = scroller.element.scrollHeight
    }
  })
  const cancelRestoreRef: React.RefObject<(() => void) | null> = { current: null }
  const view = render(
    renderRestoreHarness({
      rows,
      scroller,
      cancelRestoreRef,
      followingRef,
      leaveEnd,
      repinIfFollowing
    })
  )

  expect(scroller.getScrollTop()).toBe(300)
  expect(leaveEnd).toHaveBeenCalledTimes(1)
  expect(observer.activeCount()).toBe(1)

  // Mirror BotGroupChat jumpToLatest: cancel pending restore, then jump and resume following.
  cancelRestoreRef.current?.()
  followingRef.current = true
  scroller.element.scrollTop = scroller.element.scrollHeight
  scroller.element.dispatchEvent(new Event('scroll'))
  expect(observer.activeCount()).toBe(0)

  scroller.setScrollHeight(2000)
  virtualizerState.totalSize = 2000
  act(() => {
    observer.fire()
  })
  view.rerender(
    renderRestoreHarness({
      rows,
      scroller,
      cancelRestoreRef,
      followingRef,
      leaveEnd,
      repinIfFollowing
    })
  )

  expect(leaveEnd).toHaveBeenCalledTimes(1)
  expect(followingRef.current).toBe(true)
  expect(scroller.getScrollTop()).toBe(1400)

  view.unmount()
  expect(virtualizerState.writeAnchor).toHaveBeenLastCalledWith({ atEnd: true })
})
