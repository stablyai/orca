// @vitest-environment happy-dom

import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItemEvent } from '../../../../../shared/bots/bot-items'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { BotItemActivityList } from './BotItemActivityList'

afterEach(cleanup)

// The item page pads the Activity by px-3.5 on each side, so the narrowest pane (340px) leaves the
// list 312px and a 560px pane leaves it 532px.
const LIST_AT_NARROWEST_PANE = 340 - 2 * 14
const LIST_AT_MEDIUM_PANE = 560 - 2 * 14

const events: BotItemEvent[] = [
  {
    id: 'e1',
    kind: 'status',
    actor: { kind: 'bot', botId: fixtureCos.id, chatId: 'chat-home' },
    data: { from: 'needs_you', to: 'working', note: 'Signed in again; all fine.' },
    at: new Date(2026, 10, 20, 15, 56).getTime()
  }
]

it('wraps an event time under its line by the width of the list itself', () => {
  const { container } = render(
    <TooltipProvider>
      <BotItemActivityList bot={fixtureCos} item={makeTestBotItem(1)} events={events} />
    </TooltipProvider>
  )
  const time = container.querySelector('time')
  expect(time).not.toBeNull()
  // The query names the box it measures; an unnamed one measures whatever pane hosts the list.
  const query = /(?:^|\s)@max-\[(\d+)px\]\/([\w-]+):basis-full(?:\s|$)/.exec(time!.className)
  expect(query, time!.className).not.toBeNull()
  const [, breakpoint, name] = query!
  // That box is the list's own root, not a host around it.
  const box = time!.closest(`[class~="@container/${name}"]`)
  expect(box).not.toBeNull()
  expect(box).toBe(container.firstElementChild)
  // Container queries match `width < breakpoint`: the narrowest pane wraps, a medium one keeps the
  // time beside the line.
  expect(Number(breakpoint)).toBeGreaterThan(LIST_AT_NARROWEST_PANE)
  expect(Number(breakpoint)).toBeLessThanOrEqual(LIST_AT_MEDIUM_PANE)
})
