// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import { useBotTranscriptFollow } from '../use-bot-transcript-follow'
import {
  BOT_ITEM_COMMENT_ATTRIBUTE,
  useScrollToInitialBotItemQuestion
} from './bot-item-comment-reveal'
import type { BotItemViewRead } from './use-bot-item-view'

afterEach(cleanup)

const read: BotItemViewRead = {
  item: makeTestBotItem(1),
  events: [],
  eventsRead: false,
  refreshed: false,
  hasEarlier: false,
  failed: false,
  deleted: false,
  loadEarlier: () => {},
  retry: () => {}
}
const CARD_HEIGHT = 300
const VIEW_HEIGHT = 500

/** The question's card under `above` px of content, in a 500 px pane. */
function Page({ above, eventsRead }: { above: number; eventsRead: boolean }) {
  const follow = useBotTranscriptFollow({
    itemCount: eventsRead ? 2 : 1,
    isWorking: false,
    isVisible: true,
    disableReaderAnchor: !eventsRead
  })
  useScrollToInitialBotItemQuestion(
    follow.scrollRef,
    'e5',
    { ...read, eventsRead, refreshed: eventsRead },
    true,
    follow.scrollMessageToTop
  )
  const layout = (scroller: HTMLDivElement | null): void => {
    follow.scrollRef.current = scroller
    if (!scroller) {
      return
    }
    const card = scroller.querySelector<HTMLElement>(`[${BOT_ITEM_COMMENT_ATTRIBUTE}]`)!
    const size = (element: HTMLElement, name: string, value: number): void =>
      void Object.defineProperty(element, name, { configurable: true, value })
    size(scroller, 'clientHeight', VIEW_HEIGHT)
    size(scroller, 'offsetHeight', VIEW_HEIGHT)
    size(scroller, 'scrollHeight', above + CARD_HEIGHT)
    size(card, 'offsetHeight', CARD_HEIGHT)
    scroller.getBoundingClientRect = () => new DOMRect(0, 0, 400, VIEW_HEIGHT)
    card.getBoundingClientRect = () => new DOMRect(0, above - scroller.scrollTop, 400, CARD_HEIGHT)
  }
  return (
    <div ref={layout} data-scroller="">
      <div ref={follow.contentRef}>
        <div {...{ [BOT_ITEM_COMMENT_ATTRIBUTE]: 'e5' }} />
      </div>
    </div>
  )
}

it('keeps the question where the reader scrolled it when the rest of the Activity lands', () => {
  const { container, rerender } = render(<Page above={600} eventsRead={false} />)
  const scroller = container.querySelector<HTMLElement>('[data-scroller]')!
  scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true }))
  scroller.scrollTop = 250
  scroller.dispatchEvent(new Event('scroll'))
  rerender(<Page above={4000} eventsRead />)
  // 350 px down the pane, as before the 3400 px above it came in.
  expect(4000 - scroller.scrollTop).toBe(350)
})
