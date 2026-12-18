// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItemEvent } from '../../../../../shared/bots/bot-items'
import { useScrollToInitialBotItemQuestion } from './bot-item-comment-reveal'
import { BOT_ITEM_ACTIVITY_SLOT_ATTRIBUTE } from './use-bot-item-activity-window'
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

  act(() => {
    scroller.dispatchEvent(new WheelEvent('wheel'))
  })

  rerender({ view: makeView(freshEvents, true) })

  expect(jumpToLatest).not.toHaveBeenCalled()
})
