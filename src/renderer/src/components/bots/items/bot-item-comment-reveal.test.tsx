// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItemEvent } from '../../../../../shared/bots/bot-items'
import {
  useBotItemQuestionReveal,
  useScrollToInitialBotItemQuestion
} from './bot-item-comment-reveal'
import {
  BOT_ITEM_ACTIVITY_EXPAND_EVENT,
  BOT_ITEM_ACTIVITY_LIST_ATTRIBUTE,
  BOT_ITEM_ACTIVITY_SLOT_ATTRIBUTE
} from './use-bot-item-activity-window'
import { BOT_ITEM_COMMENT_ATTRIBUTE } from './bot-item-comment-reveal'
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

function makeScrollContainer(slotIds: string[]): {
  scroller: HTMLDivElement
  slots: Map<string, HTMLDivElement>
} {
  const scroller = document.createElement('div')
  const slots = new Map<string, HTMLDivElement>()
  for (const id of slotIds) {
    const slot = document.createElement('div')
    slot.setAttribute(BOT_ITEM_ACTIVITY_SLOT_ATTRIBUTE, id)
    scroller.appendChild(slot)
    slots.set(id, slot)
  }
  document.body.appendChild(scroller)
  return { scroller, slots }
}

function makeView(events: BotItemEvent[], refreshed: boolean): BotItemViewRead {
  return {
    item: makeTestBotItem(1, { uid: 'item-1' }),
    events,
    eventsRead: true,
    refreshed,
    failed: false,
    deleted: false,
    hasEarlier: false,
    loadEarlier: () => {},
    retry: () => {}
  }
}

it('calls jumpToLatest when cached entry target transitions to bottom on fresh read', () => {
  const { scroller, slots } = makeScrollContainer(['e1', 'e2', 'e3'])
  const scrollRef = { current: scroller }
  const scrollMessageToTop = vi.fn()
  const scrollToTop = vi.fn()
  const jumpToLatest = vi.fn()

  const cachedEvents: BotItemEvent[] = [
    { id: 'e1', kind: 'commented', actor: OWNER, at: 1, data: { text: 'Owner first reply' } },
    { id: 'e2', kind: 'commented', actor: BOT, at: 2, data: { text: 'Bot reply' } }
  ]
  const freshEvents: BotItemEvent[] = [
    ...cachedEvents,
    { id: 'e3', kind: 'commented', actor: OWNER, at: 3, data: { text: 'Owner latest reply' } }
  ]

  const { rerender } = renderHook(
    ({ view }: { view: BotItemViewRead }) =>
      useScrollToInitialBotItemQuestion(
        scrollRef,
        undefined,
        view,
        true,
        scrollMessageToTop,
        scrollToTop,
        jumpToLatest,
        'last-reply'
      ),
    { initialProps: { view: makeView(cachedEvents, false) } }
  )

  expect(scrollMessageToTop).toHaveBeenCalledTimes(1)
  expect(scrollMessageToTop).toHaveBeenCalledWith(slots.get('e2'), 'start', 8)
  expect(jumpToLatest).not.toHaveBeenCalled()

  rerender({ view: makeView(freshEvents, true) })

  expect(jumpToLatest).toHaveBeenCalledTimes(1)
  expect(scrollMessageToTop).toHaveBeenCalledTimes(1)
})

it('does not call jumpToLatest on cached entry to fresh bottom transition if the user already scrolled', () => {
  const { scroller, slots } = makeScrollContainer(['e1', 'e2', 'e3'])
  const scrollRef = { current: scroller }
  const scrollMessageToTop = vi.fn()
  const scrollToTop = vi.fn()
  const jumpToLatest = vi.fn()
  const onReaderMoved = vi.fn()

  const cachedEvents: BotItemEvent[] = [
    { id: 'e1', kind: 'commented', actor: OWNER, at: 1, data: { text: 'Owner first reply' } },
    { id: 'e2', kind: 'commented', actor: BOT, at: 2, data: { text: 'Bot reply' } }
  ]
  const freshEvents: BotItemEvent[] = [
    ...cachedEvents,
    { id: 'e3', kind: 'commented', actor: OWNER, at: 3, data: { text: 'Owner latest reply' } }
  ]

  const { rerender } = renderHook(
    ({ view }: { view: BotItemViewRead }) =>
      useScrollToInitialBotItemQuestion(
        scrollRef,
        undefined,
        view,
        true,
        scrollMessageToTop,
        scrollToTop,
        jumpToLatest,
        'last-reply',
        undefined,
        undefined,
        onReaderMoved
      ),
    { initialProps: { view: makeView(cachedEvents, false) } }
  )

  expect(scrollMessageToTop).toHaveBeenCalledTimes(1)
  expect(scrollMessageToTop).toHaveBeenCalledWith(slots.get('e2'), 'start', 8)

  act(() => {
    scroller.dispatchEvent(new WheelEvent('wheel'))
    scroller.dispatchEvent(new WheelEvent('wheel'))
  })
  expect(onReaderMoved).toHaveBeenCalledTimes(1)

  rerender({ view: makeView(freshEvents, true) })

  expect(jumpToLatest).not.toHaveBeenCalled()
})

it('calls jumpToLatest on initial open when the owner reply is the final entry under last-reply', () => {
  const { scroller } = makeScrollContainer(['e1', 'e2'])
  const scrollRef = { current: scroller }
  const scrollMessageToTop = vi.fn()
  const scrollToTop = vi.fn()
  const jumpToLatest = vi.fn()

  const events: BotItemEvent[] = [
    { id: 'e1', kind: 'commented', actor: BOT, at: 1, data: { text: 'Update' } },
    { id: 'e2', kind: 'commented', actor: OWNER, at: 2, data: { text: 'Final reply' } }
  ]

  renderHook(() =>
    useScrollToInitialBotItemQuestion(
      scrollRef,
      undefined,
      makeView(events, true),
      true,
      scrollMessageToTop,
      scrollToTop,
      jumpToLatest,
      'last-reply'
    )
  )

  expect(jumpToLatest).toHaveBeenCalledTimes(1)
  expect(scrollMessageToTop).not.toHaveBeenCalled()
  expect(scrollToTop).not.toHaveBeenCalled()
})

it('loads earlier pages and waits for a missing waiting question before settling under last-reply', () => {
  const { scroller, slots } = makeScrollContainer(['e-owner', 'e-ask', 'e-late'])
  const scrollRef = { current: scroller }
  const scrollMessageToTop = vi.fn()
  const scrollToTop = vi.fn()
  const jumpToLatest = vi.fn()
  const loadEarlier = vi.fn()

  const firstPage: BotItemViewRead = {
    ...makeView(
      [{ id: 'e-late', kind: 'commented', actor: BOT, at: 3, data: { text: 'Late' } }],
      true
    ),
    hasEarlier: true,
    loadEarlier
  }

  const { rerender } = renderHook(
    ({ view }: { view: BotItemViewRead }) =>
      useScrollToInitialBotItemQuestion(
        scrollRef,
        'e-ask',
        view,
        true,
        scrollMessageToTop,
        scrollToTop,
        jumpToLatest,
        'last-reply'
      ),
    { initialProps: { view: firstPage } }
  )

  expect(loadEarlier).toHaveBeenCalledTimes(1)
  expect(scrollToTop).not.toHaveBeenCalled()
  expect(scrollMessageToTop).not.toHaveBeenCalled()

  const loadedView: BotItemViewRead = {
    ...makeView(
      [
        { id: 'e-owner', kind: 'commented', actor: OWNER, at: 1, data: { text: 'Owner reply' } },
        { id: 'e-ask', kind: 'commented', actor: BOT, at: 2, data: { text: 'Ask' } },
        { id: 'e-late', kind: 'commented', actor: BOT, at: 3, data: { text: 'Late' } }
      ],
      true
    ),
    hasEarlier: false,
    loadEarlier
  }
  rerender({ view: loadedView })

  expect(scrollMessageToTop).toHaveBeenCalledTimes(1)
  expect(scrollMessageToTop).toHaveBeenCalledWith(slots.get('e-ask'), 'start', 8)
})

it('expands a folded ask inside held() synchronously before useLayoutEffect runs', () => {
  const scroller = document.createElement('div')
  const list = document.createElement('div')
  list.setAttribute(BOT_ITEM_ACTIVITY_LIST_ATTRIBUTE, '')
  scroller.appendChild(list)
  document.body.appendChild(scroller)

  const originalMatchMedia = window.matchMedia
  window.matchMedia = vi.fn().mockReturnValue({ matches: false })
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

  try {
    const phases: string[] = []
    let inHeld = false
    const onExpand = (event: Event): void => {
      phases.push(inHeld ? 'event-handler' : 'other')
      const eventId = (event as CustomEvent<{ eventId?: string }>).detail?.eventId
      if (eventId === 'e-ask') {
        const card = document.createElement('div')
        card.setAttribute(BOT_ITEM_COMMENT_ATTRIBUTE, 'e-ask')
        card.getBoundingClientRect = () =>
          ({ top: 0, bottom: 100, left: 0, right: 200, width: 200, height: 100 }) as DOMRect
        list.appendChild(card)
      }
    }
    list.addEventListener(BOT_ITEM_ACTIVITY_EXPAND_EVENT, onExpand)

    const scrollRef = { current: scroller }
    const scrollMessageToTop = vi.fn()
    const { result } = renderHook(() => useBotItemQuestionReveal(scrollRef, scrollMessageToTop))

    act(() => {
      inHeld = true
      result.current.held('e-ask')
      inHeld = false
    })

    expect(phases).toEqual(['event-handler'])
    const revealedCard = list.querySelector(`[${BOT_ITEM_COMMENT_ATTRIBUTE}="e-ask"]`)
    expect(revealedCard?.getAttribute('data-flash')).toBe('on')
    expect(consoleError).not.toHaveBeenCalled()
  } finally {
    consoleError.mockRestore()
    window.matchMedia = originalMatchMedia
  }
})
