// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { makeTestBotItem } from '#shared/bots/items/bot-item.test-fixture'
import { botItemQuestionEvent } from '#shared/bots/items/bot-item-question-view'
import type { BotItemEvent, BotItemLinkView } from '#shared/bots/items/bot-items'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import type { BotItemPendingCommentNotice } from '#shared/bots/items/bot-item-pending-comment-row'
import { BotItemOfflineContext } from './bot-item-offline-context'
import { BotItemBody } from './BotItemView'
import { BotItemCommentCard } from './comments/BotItemCommentCard'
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

const retryButton = (name: string): HTMLButtonElement => screen.getByRole('button', { name })

it.each([
  [{ failed: true, failedReason: 'No answer.' }, "Couldn't load activity", 'retrying'],
  [
    {
      eventsRead: true,
      hasEarlier: true,
      earlierFailed: true,
      earlierFailedReason: 'No answer.'
    },
    "Couldn't load earlier activity",
    'loadingEarlier'
  ]
] as const)(
  'keeps the failed card and its focused Retry while it retries: %o',
  async (read, words, busy) => {
    const { rerender } = render(askedPage(read))
    await act(async () => {})
    expect(screen.getByText(words).title).toBe('No answer.')
    const retry = retryButton('Retry')
    retry.focus()
    await act(async () => rerender(askedPage({ ...read, [busy]: true })))
    expect(screen.getByText(words)).toBeTruthy()
    expect(retryButton('Retry')).toBe(retry)
    expect(document.activeElement).toBe(retry)
    expect(retry.getAttribute('aria-disabled')).toBe('true')
    await act(async () =>
      rerender(<BotItemOfflineContext value>{askedPage(read)}</BotItemOfflineContext>)
    )
    expect(retryButton('Retry').disabled).toBe(true)
  }
)

function ownComment(
  notice: BotItemPendingCommentNotice | null,
  offline = false
): React.JSX.Element {
  const event: BotItemEvent = {
    id: 'pending:1',
    kind: 'commented',
    actor: { kind: 'owner' },
    at: 600,
    data: { text: 'Only the four leads.' }
  }
  return (
    <TooltipProvider>
      <BotItemCommentCard
        bot={fixtureCos}
        item={asked}
        entry={{ event }}
        notice={notice}
        offline={offline}
      />
    </TooltipProvider>
  )
}

it('shows no time on an unsent comment until its retry is sent, and keeps Retry in place', () => {
  const failure = { kind: 'failure', canRetry: true } as const
  const { rerender } = render(ownComment(failure))
  expect(screen.getByText('Not sent')).toBeTruthy()
  expect(document.querySelector('time')).toBeNull()
  const retry = retryButton('Not sent Retry')
  retry.focus()
  rerender(ownComment({ kind: 'sending', showAt: Date.now() + 60_000, retry: true }))
  expect(retryButton('Not sent Retry')).toBe(retry)
  expect(document.activeElement).toBe(retry)
  expect(document.querySelector('time')).toBeNull()
  rerender(ownComment({ kind: 'sending', showAt: 0, retry: true }))
  expect(retry.textContent).toBe('Sending…')
  rerender(ownComment({ ...failure, uploadFailed: true }))
  expect(screen.getByText('Upload failed')).toBeTruthy()
  rerender(ownComment(failure, true))
  expect(retryButton('Not sent Retry').disabled).toBe(true)
  rerender(ownComment(null))
  expect(document.querySelector('time')).toBeTruthy()
})
