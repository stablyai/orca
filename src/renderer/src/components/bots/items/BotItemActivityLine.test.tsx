// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { makeTestBotItem } from '../../../../../shared/bots/items/bot-item.test-fixture'
import type { BotItemEvent } from '../../../../../shared/bots/items/bot-items'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { BotItemActivityList } from './BotItemActivityList'

const chat = vi.hoisted((): { says: string | null } => ({ says: null }))
vi.mock('./use-bot-item-comment-wait', () => ({ useBotItemCommentWait: () => chat.says }))
afterEach(cleanup)

const agent = { kind: 'bot', botId: fixtureCos.id, chatId: 'chat-home' } as const
const made: BotItemEvent = { id: 'e1', kind: 'made', actor: agent, data: {}, at: 1 }
const comment: BotItemEvent = {
  id: 'e2',
  kind: 'commented',
  actor: { kind: 'owner' },
  data: { text: 'Go ahead.' },
  at: 2
}
const startedWorker = {
  kind: 'dispatch',
  ref: 'ctx_1',
  latest: null,
  title: 'Compare the notes',
  state: 'working',
  host: null,
  startedAt: 3,
  settledAt: null,
  report: null,
  pr: null
} as const

const list = (events: BotItemEvent[]): React.JSX.Element => (
  <TooltipProvider>
    <BotItemActivityList
      bot={fixtureCos}
      item={makeTestBotItem(1, {
        owner: { botId: fixtureCos.id, name: fixtureCos.name },
        links: [startedWorker]
      })}
      events={events}
    />
  </TooltipProvider>
)

/** Each entry's pieces of the line, first to last. */
const pieces = (container: HTMLElement): string[] =>
  [...container.querySelectorAll('[data-bot-item-activity-slot]')].map((slot) =>
    ['over', 'under'].filter((end) => slot.classList.contains(`[--item-rail-${end}:1]`)).join('+')
  )

it('ends the line at the last entry shown, and joins a waiting card only while it shows', () => {
  const { container, rerender } = render(list([]))
  expect(pieces(container)).toEqual([''])

  chat.says = 'Working on this…'
  rerender(list([made, comment]))
  expect(pieces(container)).toEqual(['under', 'over+under', 'over+under'])

  chat.says = null
  rerender(list([made, comment]))
  expect(container.querySelector('[role=status] [data-item-activity-card]')).not.toBeNull()
  expect(pieces(container)).toEqual(['under', 'over+under', 'over'])
})
