// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { makeTestBotItem } from '#shared/bots/items/bot-item.test-fixture'
import { botItemQuestionEvent } from '#shared/bots/items/bot-item-question-view'
import type { BotItemEvent, BotItemLinkView } from '#shared/bots/items/bot-items'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { BotItemBody } from './BotItemView'
import type { BotItemViewRead } from './use-bot-item-view'

afterEach(cleanup)

const unread: BotItemViewRead = {
  item: makeTestBotItem(6),
  events: [],
  eventsRead: false,
  refreshed: false,
  hasEarlier: false,
  failed: false,
  deleted: false,
  loadEarlier: () => {},
  retry: () => {}
}

const skeleton = (): Element | null => document.querySelector('[data-bot-item-activity-skeleton]')

const asked = makeTestBotItem(7, {
  status: 'needs_you',
  question: {
    eventId: 'e5',
    asked: { actor: { kind: 'bot', botId: fixtureCos.id, chatId: 'chat-home' }, at: 500 },
    text: 'Which hall?\n   - North',
    decisions: [{ question: 'Which hall?', replies: [{ label: 'North', recommended: false }] }]
  }
})
const question = botItemQuestionEvent(asked, asked.question!)

function askedPage(
  read: Partial<BotItemViewRead>,
  links: BotItemLinkView[] = []
): React.JSX.Element {
  const linked = { ...asked, links }
  return (
    <TooltipProvider>
      <BotItemBody
        bot={fixtureCos}
        item={linked}
        view={{ ...unread, item: linked, ...read }}
        deleted={read.deleted}
      />
    </TooltipProvider>
  )
}

const waitingCard = (): Element | null =>
  document.querySelector('[data-bot-item-question="waiting"]')

/** The room kept for the answer to a comment sent during this visit. */
const heldRoom = (): Element | null =>
  document.querySelector('[role="status"] [data-item-activity-card]')

it('shows the open question alone at once, and keeps its card as the rest lands', async () => {
  const worker: BotItemLinkView = {
    kind: 'dispatch',
    ref: 'dispatch:1',
    latest: null,
    title: 'Compare halls',
    state: 'completed',
    host: null,
    startedAt: 100,
    settledAt: 900,
    report: null,
    pr: null
  }
  const slots = (): number => document.querySelectorAll('[data-bot-item-activity-slot]').length
  const { rerender } = render(askedPage({}, [worker]))
  const card = waitingCard()
  expect(card?.textContent).toContain('North')
  expect(skeleton()).toBeTruthy()
  // Its worker's rows wait for the read, where they stand among the rest.
  expect(slots()).toBe(1)
  const landed = { events: [question], eventsRead: true, refreshed: true }
  await act(async () => rerender(askedPage(landed, [worker])))
  expect(waitingCard()).toBe(card)
  expect(skeleton()).toBeNull()
  expect(slots()).toBe(3)
})

it.each([{ failed: true }, { deleted: true }])(
  'takes the early question away once its read ends %o',
  async (state) => {
    const { rerender } = render(askedPage({}))
    expect(waitingCard()).toBeTruthy()
    await act(async () => rerender(askedPage(state)))
    expect(document.querySelector('[data-bot-item-comment-id="e5"]')).toBeNull()
    expect(screen.queryByText('North')).toBeNull()
  }
)

it('holds no room for a wait on a comment sent before the item was opened', async () => {
  const older: BotItemEvent = {
    id: 'e6',
    kind: 'commented',
    actor: { kind: 'owner' },
    at: 600,
    data: { text: 'Take your time' }
  }
  const { rerender } = render(askedPage({}))
  const landed = { events: [question, older], eventsRead: true, refreshed: true }
  await act(async () => rerender(askedPage(landed)))
  expect(document.querySelector('[data-bot-item-comment-id="e6"]')).toBeTruthy()
  expect(heldRoom()).toBeNull()
})

it('holds room for a reply still on its way only during the visit that sent it', async () => {
  const first = render(askedPage({}))
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: /North/ })))
  expect(heldRoom()).toBeTruthy()
  first.unmount()
  await act(async () => void render(askedPage({})))
  expect(document.querySelectorAll('[data-bot-item-comment-id]')).toHaveLength(2)
  expect(heldRoom()).toBeNull()
})

it('offers Copy only once the whole item is read, and keeps it when a later read fails', async () => {
  const copy = (): Element | null => screen.queryByRole('button', { name: 'Copy item' })
  const { rerender } = render(askedPage({}))
  expect(copy()).toBeNull()
  await act(async () => rerender(askedPage({ failed: true })))
  expect(copy()).toBeNull()
  await act(async () => rerender(askedPage({ events: [question], eventsRead: true })))
  expect(copy()).toBeTruthy()
  await act(async () => rerender(askedPage({ events: [question], eventsRead: true, failed: true })))
  expect(copy()).toBeTruthy()
})
