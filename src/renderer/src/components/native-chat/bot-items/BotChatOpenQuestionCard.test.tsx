// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as BotItemsModule from '@/components/bots/items/use-bot-items'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { Bot } from '../../../../../shared/bot-types'
import { botItemAskText, botItemQuestionView } from '../../../../../shared/bots/bot-item-ask'
import type { BotItem, BotItemEvent } from '../../../../../shared/bots/bot-items'
import { WorkerDockRoster } from '../tools/tasks/dock/WorkerDockRoster'
import type { WorkerDockRowView } from '../tools/tasks/dock/WorkerDockRow'
import { botChatOpenQuestionCountLabel, botChatOpenQuestionItems } from './bot-chat-open-questions'

const host = vi.hoisted(() => ({
  showBotItem: vi.fn(),
  commentOnBotItem: vi.fn()
}))

vi.mock('@/components/bots/items/use-bot-items', async (importOriginal) => {
  const actual = await importOriginal<typeof BotItemsModule>()
  return {
    ...actual,
    showBotItem: host.showBotItem,
    commentOnBotItem: host.commentOnBotItem
  }
})
vi.mock('@/components/bots/bot-host-capability', () => ({ botHostTakes: () => true }))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

const NOW = 1_800_000_000_000

const BOT: Bot = {
  id: 'agent-1',
  name: 'Builder',
  hostId: 'local',
  folder: 'builder',
  folderWorkspaceId: 'fw-builder',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'chat-home',
  createdAt: NOW,
  updatedAt: NOW
}

function makeAskItem(
  number: number,
  title: string,
  context: string,
  prompt: string,
  options: { label: string; recommended?: boolean }[],
  lastActivityAt = NOW + number
): { item: BotItem; event: BotItemEvent } {
  const ask = {
    context,
    questions: [
      {
        prompt,
        options: options.map(({ label }) => ({ label })),
        recommended: Math.max(
          0,
          options.findIndex((opt) => opt.recommended)
        )
      }
    ]
  }
  const eventId = `e${number}`
  const text = botItemAskText(ask)
  const event: BotItemEvent = {
    id: eventId,
    kind: 'commented',
    actor: { kind: 'bot', botId: BOT.id, chatId: BOT.chatSessionId! },
    data: { text, ask },
    at: lastActivityAt
  }
  const item: BotItem = {
    uid: `item-${number}`,
    number,
    owner: { botId: BOT.id, name: BOT.name },
    title,
    description: null,
    doneMeans: null,
    status: 'needs_you',
    chat: { id: BOT.chatSessionId!, kind: 'home', title: null },
    madeBy: null,
    question: botItemQuestionView(eventId, event.data),
    waitingAsk: eventId,
    closeNote: null,
    wait: null,
    links: [],
    version: 1,
    lastEventId: eventId,
    othersLastEventId: eventId,
    snoozedUntil: null,
    lastActivityAt,
    createdAt: NOW,
    updatedAt: lastActivityAt,
    closedAt: null
  }
  return { item, event }
}

function makeWorkerRow(id: string): WorkerDockRowView {
  return {
    id,
    dispatchId: id,
    source: BOT.chatSessionId!,
    kind: 'worker',
    name: 'Claude',
    title: `Worker ${id}`,
    model: null,
    state: 'running',
    changedAt: NOW,
    startedAt: NOW,
    reason: null,
    settlement: null,
    resultId: null,
    stoppable: true,
    ownerActionsAvailable: true
  }
}

beforeEach(() => {
  host.showBotItem.mockReset()
  host.commentOnBotItem.mockReset()
  host.commentOnBotItem.mockResolvedValue({ eventId: 'e999' })
})

afterEach(cleanup)

it('filters live items to open, unanswered questions and excludes look-only Needs you items', () => {
  const { item: asking } = makeAskItem(
    828,
    'Static egress IPs',
    'Webhook allowlist blocks dynamic NAT.',
    'Provision static egress IPs in both regions?',
    [{ label: 'US-East only', recommended: true }, { label: 'Both US and EU' }]
  )
  const lookOnlyNoQuestion: BotItem = {
    ...asking,
    uid: 'look-only-1',
    number: 829,
    title: 'Review draft',
    question: null,
    waitingAsk: undefined
  }
  const lookOnlyCommentNoAsk: BotItem = {
    ...asking,
    uid: 'look-only-2',
    number: 830,
    title: 'Check screenshots',
    question: { eventId: 'e830', text: 'Ready for your look', gist: 'Ready for your look' },
    waitingAsk: undefined
  }
  const snoozed: BotItem = {
    ...asking,
    uid: 'snoozed-1',
    number: 831,
    snoozedUntil: NOW + 60_000
  }
  const working: BotItem = {
    ...asking,
    uid: 'working-1',
    number: 832,
    status: 'working'
  }
  expect(
    botChatOpenQuestionItems(
      [lookOnlyNoQuestion, lookOnlyCommentNoAsk, snoozed, working, asking],
      NOW
    ).map((item) => item.uid)
  ).toEqual(['item-828'])
})

it('formats pill count badge for 1 (circle), 12 (pill), and 120 (99+)', () => {
  expect(botChatOpenQuestionCountLabel(1)).toBe('1')
  expect(botChatOpenQuestionCountLabel(12)).toBe('12')
  expect(botChatOpenQuestionCountLabel(120)).toBe('99+')

  for (const [count, expectedText, expectsWidePadding] of [
    [1, '1', false],
    [12, '12', true],
    [120, '99+', true]
  ] as const) {
    const items = Array.from(
      { length: count },
      (_, index) =>
        makeAskItem(index + 1, `Item ${index + 1}`, 'Context', `Question ${index + 1}?`, [
          { label: 'Yes', recommended: true }
        ]).item
    )
    const view = render(
      <WorkerDockRoster
        identities={[]}
        rows={new Map()}
        visible
        expanded={false}
        onExpandedChange={() => {}}
        pending={new Set()}
        onOpen={() => {}}
        onAction={() => {}}
        onClearAll={() => {}}
        botQuestions={{ bot: BOT, items, onAnswered: () => {} }}
      />
    )
    const badge = view.container.querySelector('[data-bot-question-pill-count]')!
    expect(badge.textContent).toBe(expectedText)
    expect(badge.className.includes('px-1.5')).toBe(expectsWidePadding)
    view.unmount()
  }
})

it('opens from the pill, pages between questions, records answers via commentOnBotItem, and returns the pill to normal', async () => {
  const first = makeAskItem(
    831,
    'One-layer tab strip contrast',
    'The tab strip branch is green.',
    'Merge the tab strip PR now?',
    [
      { label: 'Wait for refreshed frames, then merge', recommended: true },
      { label: 'Merge now and refresh later' }
    ],
    NOW + 200
  )
  const second = makeAskItem(
    828,
    'Static egress IPs',
    'Enterprise allowlist blocks dynamic NAT.',
    'Provision static egress IPs in both regions?',
    [
      { label: 'Start with US-East only', recommended: true },
      { label: 'Provision both regions now' }
    ],
    NOW + 100
  )
  const byUid = new Map([
    [first.item.uid, first],
    [second.item.uid, second]
  ])
  host.showBotItem.mockImplementation(async (_bot, uid: string) => {
    const found = byUid.get(uid)!
    return { item: found.item, events: [found.event] }
  })

  const worker = makeWorkerRow('w1')
  const workerMap = new Map([[worker.id, worker]])
  const identities = [
    {
      id: worker.id,
      kind: worker.kind,
      state: worker.state,
      changedAt: worker.changedAt,
      settlement: null,
      ownerActionsAvailable: true
    }
  ]

  function Harness() {
    const [expanded, setExpanded] = useState(false)
    const [openItems, setOpenItems] = useState<BotItem[]>([first.item, second.item])
    return (
      <WorkerDockRoster
        identities={identities}
        rows={workerMap}
        visible
        expanded={expanded}
        onExpandedChange={setExpanded}
        pending={new Set()}
        onOpen={() => {}}
        onAction={() => {}}
        onClearAll={() => {}}
        botQuestions={
          openItems.length > 0
            ? {
                bot: BOT,
                items: openItems,
                onAnswered: (uid) => setOpenItems((prev) => prev.filter((item) => item.uid !== uid))
              }
            : undefined
        }
      />
    )
  }

  const { container } = render(
    <TooltipProvider>
      <Harness />
    </TooltipProvider>
  )
  const pill = container.querySelector<HTMLButtonElement>('[data-worker-dock-pill]')!
  expect(container.querySelector('[data-bot-question-pill-count]')?.textContent).toBe('2')
  expect(container.querySelector('[data-bot-question-pill-text]')?.textContent).toContain(
    'Merge the tab strip PR now?'
  )
  expect(pill.textContent).toContain('1 running')

  // Clicking the pill opens the popover with the question card above the Running list.
  fireEvent.click(pill)
  expect(container.querySelector('[data-bot-chat-question-title]')?.textContent).toContain(
    '#831 One-layer tab strip contrast'
  )
  expect(container.querySelector('[data-bot-chat-question-page]')?.textContent).toBe('1/2')

  // Paging moves to 2/2.
  fireEvent.click(screen.getByRole('button', { name: 'Next question' }))
  expect(container.querySelector('[data-bot-chat-question-page]')?.textContent).toBe('2/2')
  expect(container.querySelector('[data-bot-chat-question-title]')?.textContent).toContain(
    '#828 Static egress IPs'
  )

  // Answering 2/2 records via commentOnBotItem and advances to the remaining question without pager.
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /Start with US-East only/ }))
  })
  expect(host.commentOnBotItem).toHaveBeenCalledWith(
    BOT,
    'item-828',
    'Start with US-East only',
    [],
    expect.any(String),
    'e828',
    false,
    undefined,
    undefined
  )
  expect(container.querySelector('[data-bot-question-pill-count]')?.textContent).toBe('1')
  expect(container.querySelector('[data-bot-chat-question-pager]')).toBeNull()
  expect(container.querySelector('[data-bot-chat-question-title]')?.textContent).toContain(
    '#831 One-layer tab strip contrast'
  )

  // Answering the last question closes the popover and returns the pill to today's normal running pill.
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /Wait for refreshed frames, then merge/ }))
  })
  expect(host.commentOnBotItem).toHaveBeenCalledWith(
    BOT,
    'item-831',
    'Wait for refreshed frames, then merge',
    [],
    expect.any(String),
    'e831',
    false,
    undefined,
    undefined
  )
  expect(container.querySelector('[data-bot-question-pill-count]')).toBeNull()
  expect(container.querySelector('[data-bot-question-pill-text]')).toBeNull()
  expect(container.querySelector('[data-worker-dock-pill]')?.textContent).toContain('1 running')
})
