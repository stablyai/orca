// @vitest-environment happy-dom
import { createElement, useRef } from 'react'
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { botItemActivity } from '../../../../../shared/bots/items/bot-item-activity'
import { makeTestBotItem } from '../../../../../shared/bots/items/bot-item.test-fixture'
import type { BotItemEvent } from '../../../../../shared/bots/items/bot-items'
import { useScrollToInitialBotItemQuestion } from './comments/bot-item-comment-reveal'
import { BOT_ITEM_ACTIVITY_SLOT_ATTRIBUTE } from './activity/use-bot-item-activity-window'
import { useBotItemActivityFold } from './use-bot-item-activity-fold'
import type { BotItemViewRead } from './use-bot-item-view'

vi.mock('@/store/use-app-store-keys', () => ({
  useAppStoreKey: () => undefined
}))

afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
})

const BOT = { kind: 'bot' as const, botId: 'bot-a', chatId: 'chat-home' }
const OWNER = { kind: 'owner' as const }

function makeEntries(events: BotItemEvent[]) {
  return botItemActivity(makeTestBotItem(1, { uid: 'item-1' }), events)
}

it('transitions cached open to fresh before-entry when a reply arrives, unless waitingLoading or manually opened', () => {
  const list = document.createElement('div')
  document.body.appendChild(list)
  const listRef = { current: list }

  const cachedEvents: BotItemEvent[] = [
    { id: 'e1', kind: 'commented', actor: BOT, at: 1, data: { text: 'Initial bot update' } }
  ]
  const freshEvents: BotItemEvent[] = [
    ...cachedEvents,
    { id: 'e2', kind: 'commented', actor: OWNER, at: 2, data: { text: 'Reply on another device' } },
    { id: 'e3', kind: 'commented', actor: BOT, at: 3, data: { text: 'Follow-up update' } }
  ]

  const { result, rerender } = renderHook(
    ({
      events,
      refreshed,
      waitingLoading = false
    }: {
      events: BotItemEvent[]
      refreshed: boolean
      waitingLoading?: boolean
    }) =>
      useBotItemActivityFold({
        listRef,
        entries: makeEntries(events),
        initialScrollPosition: 'last-reply',
        viewer: { shareViewer: undefined },
        waitingLoading,
        refreshed,
        readerMoved: false
      }),
    { initialProps: { events: cachedEvents, refreshed: false, waitingLoading: false } }
  )

  expect(result.current.earlierFolded).toBe(false)
  expect(result.current.expandFromIndex).toBe(0)

  // Waiting for an earlier ask delays the fresh fold update until waitingLoading clears.
  rerender({ events: freshEvents, refreshed: true, waitingLoading: true })
  expect(result.current.earlierFolded).toBe(false)

  rerender({ events: freshEvents, refreshed: true, waitingLoading: false })
  expect(result.current.earlierFolded).toBe(true)
  expect(result.current.earlierCount).toBe(2)
  expect(result.current.shownEntries.map((entry) => entry.key)).toEqual(['e3'])
  expect(result.current.expandFromIndex).toBe(2)
})

it('does not refold on cached open to fresh read after the user manually expanded', () => {
  const list = document.createElement('div')
  document.body.appendChild(list)
  const listRef = { current: list }
  const onExpandEarlier = vi.fn()

  const cachedEvents: BotItemEvent[] = [
    { id: 'e1', kind: 'commented', actor: BOT, at: 1, data: { text: 'Initial bot update' } }
  ]
  const freshEvents: BotItemEvent[] = [
    ...cachedEvents,
    { id: 'e2', kind: 'commented', actor: OWNER, at: 2, data: { text: 'Reply on another device' } },
    { id: 'e3', kind: 'commented', actor: BOT, at: 3, data: { text: 'Follow-up update' } }
  ]

  const { result, rerender } = renderHook(
    ({ events, refreshed }: { events: BotItemEvent[]; refreshed: boolean }) =>
      useBotItemActivityFold({
        listRef,
        entries: makeEntries(events),
        initialScrollPosition: 'last-reply',
        viewer: { shareViewer: undefined },
        waitingLoading: false,
        refreshed,
        onExpandEarlier,
        readerMoved: false
      }),
    { initialProps: { events: cachedEvents, refreshed: false, waitingLoading: false } }
  )

  act(() => {
    result.current.expandEarlier()
  })
  expect(onExpandEarlier).toHaveBeenCalledTimes(1)

  rerender({ events: freshEvents, refreshed: true, waitingLoading: false })
  expect(result.current.earlierFolded).toBe(false)
})

it('does not fold when waitingLoading clears after the reader already moved', () => {
  const list = document.createElement('div')
  document.body.appendChild(list)
  const listRef = { current: list }

  const events: BotItemEvent[] = [
    { id: 'e1', kind: 'commented', actor: BOT, at: 1, data: { text: 'Initial bot update' } },
    { id: 'e2', kind: 'commented', actor: OWNER, at: 2, data: { text: 'Owner reply' } },
    { id: 'e3', kind: 'commented', actor: BOT, at: 3, data: { text: 'Follow-up update' } }
  ]

  const { result, rerender } = renderHook(
    ({ waitingLoading, readerMoved }: { waitingLoading: boolean; readerMoved: boolean }) =>
      useBotItemActivityFold({
        listRef,
        entries: makeEntries(events),
        initialScrollPosition: 'last-reply',
        viewer: { shareViewer: undefined },
        waitingLoading,
        refreshed: true,
        readerMoved
      }),
    { initialProps: { waitingLoading: true, readerMoved: false } }
  )

  expect(result.current.earlierFolded).toBe(false)

  rerender({ waitingLoading: true, readerMoved: true })
  rerender({ waitingLoading: false, readerMoved: true })
  expect(result.current.earlierFolded).toBe(false)
  expect(result.current.shownEntries.map((entry) => entry.key)).toEqual(['e1', 'e2', 'e3'])
})

it('folds cached-to-fresh DOM during render before the parent initial scroll layout effect reads slot positions', () => {
  const item = makeTestBotItem(1, { uid: 'item-1' })
  const cachedEvents: BotItemEvent[] = [
    { id: 'e1', kind: 'commented', actor: BOT, at: 1, data: { text: 'Initial bot update' } }
  ]
  const freshEvents: BotItemEvent[] = [
    ...cachedEvents,
    { id: 'e2', kind: 'commented', actor: OWNER, at: 2, data: { text: 'Reply on another device' } },
    { id: 'e3', kind: 'commented', actor: BOT, at: 3, data: { text: 'Follow-up update' } }
  ]

  const seenSlotsAtScroll: string[][] = []
  const scrollMessageToTop = vi.fn((target: HTMLElement) => {
    const scroller = target.closest('[data-test-scroller]')
    const keys = [
      ...(scroller?.querySelectorAll(`[${BOT_ITEM_ACTIVITY_SLOT_ATTRIBUTE}]`) ?? [])
    ].map((node) => node.getAttribute(BOT_ITEM_ACTIVITY_SLOT_ATTRIBUTE) ?? '')
    seenSlotsAtScroll.push(keys)
  })
  const scrollToTop = vi.fn()
  const jumpToLatest = vi.fn()

  function ChildList({ events, refreshed }: { events: BotItemEvent[]; refreshed: boolean }) {
    const listRef = useRef<HTMLDivElement | null>(null)
    const { earlierFolded, shownEntries } = useBotItemActivityFold({
      listRef,
      entries: botItemActivity(item, events),
      initialScrollPosition: 'last-reply',
      viewer: { shareViewer: undefined },
      waitingLoading: false,
      refreshed,
      readerMoved: false
    })
    return createElement(
      'div',
      { ref: listRef, 'data-earlier-folded': String(earlierFolded) },
      shownEntries.map((entry) =>
        createElement('div', {
          key: entry.key,
          [BOT_ITEM_ACTIVITY_SLOT_ATTRIBUTE]: entry.key
        })
      )
    )
  }

  function Parent({ view }: { view: BotItemViewRead }) {
    const scrollRef = useRef<HTMLDivElement | null>(null)
    useScrollToInitialBotItemQuestion(
      scrollRef,
      undefined,
      view,
      true,
      scrollMessageToTop,
      scrollToTop,
      jumpToLatest,
      'last-reply'
    )
    return createElement(
      'div',
      { ref: scrollRef, 'data-test-scroller': '' },
      createElement(ChildList, { events: view.events as BotItemEvent[], refreshed: view.refreshed })
    )
  }

  const makeView = (events: BotItemEvent[], refreshed: boolean): BotItemViewRead => ({
    item,
    events,
    eventsRead: true,
    refreshed,
    failed: false,
    deleted: false,
    hasEarlier: false,
    loadEarlier: () => {},
    retry: () => {}
  })

  const { rerender } = render(createElement(Parent, { view: makeView(cachedEvents, false) }))
  expect(scrollToTop).toHaveBeenCalledTimes(1)
  expect(scrollMessageToTop).not.toHaveBeenCalled()

  rerender(createElement(Parent, { view: makeView(freshEvents, true) }))
  expect(scrollMessageToTop).toHaveBeenCalledTimes(1)
  expect(scrollMessageToTop.mock.calls[0]?.[0].getAttribute(BOT_ITEM_ACTIVITY_SLOT_ATTRIBUTE)).toBe(
    'e3'
  )
  expect(seenSlotsAtScroll).toEqual([['e3']])
})
