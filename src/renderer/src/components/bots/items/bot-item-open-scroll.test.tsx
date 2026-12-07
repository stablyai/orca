// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { useLayoutEffect, useRef } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BotItemEvent } from '../../../../../shared/bots/bot-items'
import {
  BOT_ITEM_COMMENT_ATTRIBUTE,
  useScrollToInitialBotItemQuestion
} from './bot-item-comment-reveal'
import { botItemPopoverHoldsEscape } from './bot-item-comment-typing'
import type { BotItemViewRead } from './use-bot-item-view'
import { useScrollPaddingBelow } from './use-bot-item-scroll-padding'

afterEach(cleanup)

const HEADER_HEIGHT = 64

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
    this: HTMLElement
  ) {
    return this.dataset.header !== undefined ? HEADER_HEIGHT : 0
  })
  return () => vi.restoreAllMocks()
})

function event(id: string): BotItemEvent {
  return { id, kind: 'snoozed', actor: { kind: 'owner' }, data: { until: 0 }, at: 0 }
}

function view(events: string[], read: Partial<BotItemViewRead> = {}): BotItemViewRead {
  return {
    item: null,
    events: events.map(event),
    eventsRead: true,
    refreshed: true,
    hasEarlier: false,
    failed: false,
    deleted: false,
    loadEarlier: () => {},
    retry: () => {},
    ...read
  }
}

function Question({
  events,
  questionId,
  read,
  scrollTo
}: {
  events: string[]
  questionId: string | undefined
  read: BotItemViewRead
  scrollTo: (element: HTMLElement) => void
}): React.JSX.Element {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const headerRef = useScrollToInitialBotItemQuestion(scrollRef, questionId, read, true, scrollTo)
  return (
    <div ref={scrollRef}>
      <div ref={headerRef} data-header="" />
      {events.map((id) => (
        <article key={id} {...{ [BOT_ITEM_COMMENT_ATTRIBUTE]: id }} />
      ))}
    </div>
  )
}

type ScrollTo = (element: HTMLElement) => void

function scrolledIds(scrollTo: ReturnType<typeof vi.fn<ScrollTo>>): (string | null)[] {
  return scrollTo.mock.calls.map(([element]) => element.getAttribute(BOT_ITEM_COMMENT_ATTRIBUTE))
}

it('scrolls to the ask a fresh read brings when the reopened item painted without one', () => {
  const scrollTo = vi.fn<ScrollTo>()
  const cached = ['a', 'b']
  const { rerender } = render(
    <Question
      events={cached}
      questionId={undefined}
      read={view(cached, { refreshed: false })}
      scrollTo={scrollTo}
    />
  )
  expect(scrollTo).not.toHaveBeenCalled()
  const fresh = ['a', 'b', 'ask']
  rerender(<Question events={fresh} questionId="ask" read={view(fresh)} scrollTo={scrollTo} />)
  expect(scrolledIds(scrollTo)).toEqual(['ask'])
})

it('moves to the newer ask a fresh read names, then stays put', () => {
  const scrollTo = vi.fn<ScrollTo>()
  const cached = ['old-ask', 'b']
  const { rerender } = render(
    <Question
      events={cached}
      questionId="old-ask"
      read={view(cached, { refreshed: false })}
      scrollTo={scrollTo}
    />
  )
  expect(scrolledIds(scrollTo)).toEqual(['old-ask'])
  const fresh = ['old-ask', 'b', 'new-ask']
  rerender(<Question events={fresh} questionId="new-ask" read={view(fresh)} scrollTo={scrollTo} />)
  expect(scrolledIds(scrollTo)).toEqual(['old-ask', 'new-ask'])
  // Settled: an ask arriving while the reader is in the item does not pull the scroll.
  const later = [...fresh, 'later-ask']
  rerender(
    <Question events={later} questionId="later-ask" read={view(later)} scrollTo={scrollTo} />
  )
  expect(scrolledIds(scrollTo)).toEqual(['old-ask', 'new-ask'])
})

it('keeps the cached scroll when the fresh read confirms the same ask', () => {
  const scrollTo = vi.fn<ScrollTo>()
  const events = ['ask']
  const { rerender } = render(
    <Question
      events={events}
      questionId="ask"
      read={view(events, { refreshed: false })}
      scrollTo={scrollTo}
    />
  )
  rerender(<Question events={events} questionId="ask" read={view(events)} scrollTo={scrollTo} />)
  expect(scrolledIds(scrollTo)).toEqual(['ask'])
})

it('pads the scroller below the header before its open scroll reads it', () => {
  const paddings: string[] = []
  const scrollTo = vi.fn<ScrollTo>((element) =>
    paddings.push(element.parentElement?.style.scrollPaddingTop ?? '')
  )
  render(<Question events={['ask']} questionId="ask" read={view(['ask'])} scrollTo={scrollTo} />)
  expect(paddings).toEqual([`${HEADER_HEIGHT}px`])
})

function PaddedScroller({ onLayout }: { onLayout: (padding: string) => void }): React.JSX.Element {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const headerRef = useScrollPaddingBelow(scrollRef, null)
  // Declared after it, like the Needs you scroll on open.
  useLayoutEffect(() => onLayout(scrollRef.current?.style.scrollPaddingTop ?? ''))
  return (
    <div ref={scrollRef}>
      <div ref={headerRef} data-header="" />
    </div>
  )
}

it('sets the header padding before a layout-time scroll on open reads it', () => {
  const onLayout = vi.fn()
  render(<PaddedScroller onLayout={onLayout} />)
  expect(onLayout).toHaveBeenCalledWith(`${HEADER_HEIGHT}px`)
})

it('keeps Escape in the popover while an IME composes, even with an empty draft', () => {
  const comment = { holdsEscape: () => false }
  const composing = new KeyboardEvent('keydown', { key: 'Escape', isComposing: true })
  expect(botItemPopoverHoldsEscape(composing, comment)).toBe(true)
  expect(botItemPopoverHoldsEscape(composing, null)).toBe(true)
  const plain = new KeyboardEvent('keydown', { key: 'Escape' })
  expect(botItemPopoverHoldsEscape(plain, comment)).toBe(false)
  expect(botItemPopoverHoldsEscape(plain, { holdsEscape: () => true })).toBe(true)
})
