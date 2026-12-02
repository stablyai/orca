// @vitest-environment happy-dom
// Every Activity row kind renders through the one shared card, its header led by the same 20 px avatar slot.
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItemEvent } from '../../../../../shared/bots/bot-items'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { BotItemActivityList } from './BotItemActivityList'

afterEach(cleanup)

const agent = { kind: 'bot', botId: fixtureCos.id, chatId: 'chat-home' } as const
const events: BotItemEvent[] = [
  { id: 'e1', kind: 'made', actor: agent, data: { status: 'planned' }, at: 1 },
  { id: 'e2', kind: 'status', actor: agent, data: { from: 'planned', to: 'working' }, at: 2 },
  { id: 'e3', kind: 'commented', actor: agent, data: { text: 'Merged fix B.' }, at: 3 },
  { id: 'e4', kind: 'commented', actor: { kind: 'owner' }, data: { text: 'Thanks.' }, at: 4 },
  {
    id: 'e5',
    kind: 'status',
    actor: agent,
    data: { from: 'working', to: 'done', note: 'Shipped' },
    at: 5
  },
  {
    id: 'e6',
    kind: 'status',
    actor: { kind: 'owner' },
    data: { from: 'done', to: 'working' },
    at: 6
  },
  { id: 'e7', kind: 'status', actor: agent, data: { from: 'working', to: 'waiting' }, at: 9 }
]

it('renders every row kind as the shared card with the same avatar slot first', () => {
  const item = makeTestBotItem(1, {
    owner: { botId: fixtureCos.id, name: fixtureCos.name },
    status: 'waiting',
    wait: { text: 'CI on the merge commit', at: 9 },
    links: [
      {
        kind: 'dispatch',
        ref: 'ctx_1',
        latest: null,
        title: 'Smoke check',
        state: 'completed',
        host: null,
        startedAt: 7,
        settledAt: 8,
        report: { subject: 'Smoke check passed', body: null },
        pr: null
      }
    ]
  })
  const { container } = render(
    <TooltipProvider>
      <BotItemActivityList bot={fixtureCos} item={item} events={events} />
    </TooltipProvider>
  )
  const cards = [...container.querySelectorAll('[data-item-activity-card]')]
  // made, two moves, two comments, done with its note, reopen, worker started and finished, Waiting.
  expect(cards).toHaveLength(9)
  for (const card of cards) {
    expect(card.firstElementChild?.firstElementChild?.firstElementChild?.className).toContain(
      'size-5'
    )
  }
  expect(cards.at(-1)?.textContent).toContain(fixtureCos.name)
  expect(cards.at(-1)?.textContent).toContain('CI on the merge commit')
})
