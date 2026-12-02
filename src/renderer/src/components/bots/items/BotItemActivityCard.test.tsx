// @vitest-environment happy-dom
// Every Activity row kind renders through the one shared card and names who did it first. Layout (the
// avatar and body columns) is checked in Chromium on the `everyKindNarrow` fixture, not here.
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItemEvent, BotItemLinkView } from '../../../../../shared/bots/bot-items'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { BotItemActivityList } from './BotItemActivityList'

afterEach(cleanup)

const agent = { kind: 'bot', botId: fixtureCos.id, chatId: 'chat-home' } as const
const owner = { kind: 'owner' } as const
const orca = { kind: 'orca', why: 'wait' } as const
const wait = { id: 'w-a', name: 'CI watch', on: [] }
const events: BotItemEvent[] = [
  { id: 'e1', kind: 'made', actor: agent, data: { status: 'planned' }, at: 1 },
  {
    id: 'e2',
    kind: 'edited',
    actor: agent,
    data: { fields: { title: { from: 'Fix B', to: 'Merge fix B' } } },
    at: 2
  },
  { id: 'e3', kind: 'linked', actor: agent, data: { links: ['stablyai/orca#1'] }, at: 3 },
  {
    id: 'e4',
    kind: 'linked',
    actor: agent,
    data: { links: ['automation:w-a'], automations: [wait] },
    at: 4
  },
  {
    id: 'e5',
    kind: 'wait_ended',
    actor: orca,
    data: { ...wait, ending: { kind: 'cancelled', at: 5 } },
    at: 5
  },
  { id: 'e6', kind: 'snoozed', actor: owner, data: {}, at: 6 },
  { id: 'e7', kind: 'unsnoozed', actor: orca, data: { early: true }, at: 7 },
  { id: 'e8', kind: 'unsnoozed', actor: owner, data: {}, at: 8 },
  { id: 'e9', kind: 'status', actor: agent, data: { from: 'planned', to: 'working' }, at: 9 },
  { id: 'e10', kind: 'commented', actor: agent, data: { text: 'Merged fix B.' }, at: 10 },
  { id: 'e11', kind: 'commented', actor: owner, data: { text: 'Thanks.' }, at: 11 },
  {
    id: 'e12',
    kind: 'status',
    actor: agent,
    data: { from: 'working', to: 'done', note: 'Shipped' },
    at: 12
  },
  { id: 'e13', kind: 'status', actor: owner, data: { from: 'done', to: 'working' }, at: 13 },
  { id: 'e14', kind: 'status', actor: agent, data: { from: 'working', to: 'waiting' }, at: 30 }
]

function worker(ref: string, state: 'completed' | 'failed', at: number): BotItemLinkView {
  return {
    kind: 'dispatch',
    ref,
    latest: null,
    title: 'Smoke check',
    state,
    host: null,
    startedAt: at,
    settledAt: at + 1,
    report: state === 'completed' ? { subject: 'Smoke check passed', body: null } : null,
    reason: state === 'failed' ? 'Agent process lost' : null,
    pr: null
  }
}

it('renders every row kind as the shared card, its actor named first', () => {
  const item = makeTestBotItem(1, {
    owner: { botId: fixtureCos.id, name: fixtureCos.name },
    status: 'waiting',
    wait: { text: 'CI on the merge commit', at: 30 },
    links: [worker('ctx_1', 'completed', 20), worker('ctx_2', 'failed', 22)]
  })
  const { container } = render(
    <TooltipProvider>
      <BotItemActivityList bot={fixtureCos} item={item} events={events} />
    </TooltipProvider>
  )
  const cards = [...container.querySelectorAll('[data-item-activity-card]')]
  // 13 events (the move to Waiting is its card), two workers' starts and ends, and the Waiting card.
  expect(cards).toHaveLength(13 + 4 + 1)
  // The header's words beside the avatar: a name, or an event's sentence.
  const headings = cards.map(
    (card) => card.firstElementChild?.firstElementChild?.children[1]?.textContent ?? ''
  )
  const actors = 'CoS CoS CoS CoS Orca You Orca You CoS CoS You CoS You CoS CoS CoS CoS CoS'.split(
    ' '
  )
  expect(headings.map((text, index) => text.startsWith(actors[index]!))).not.toContain(false)
  expect(cards.at(-1)?.textContent).toContain('CI on the merge commit')
  expect(cards.map((card) => card.textContent).join('\n')).toContain('Shipped')
})

it('labels each opened field of a two-field edit above its own before and after', () => {
  const edit: BotItemEvent = {
    id: 'e1',
    kind: 'edited',
    actor: agent,
    data: {
      fields: {
        title: { from: 'Fix B', to: 'Merge fix B' },
        doneMeans: { from: 'Merged', to: 'Merged and tagged' }
      }
    },
    at: 1
  }
  render(
    <TooltipProvider>
      <BotItemActivityList
        bot={fixtureCos}
        item={makeTestBotItem(1, { owner: { botId: fixtureCos.id, name: fixtureCos.name } })}
        events={[edit]}
      />
    </TooltipProvider>
  )
  for (const toggle of screen.getAllByRole('button', { expanded: false })) {
    fireEvent.click(toggle)
  }
  const blocks = ['title', 'done means'].map(
    (label) => screen.getByText(label, { exact: true }).parentElement?.textContent
  )
  expect(blocks).toEqual(['titleFix BMerge fix B', 'done meansMergedMerged and tagged'])
})
