// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import {
  BOT_ITEM_DESCRIPTION_SNIPPET_LIMIT,
  botItemDescriptionSnippet
} from '../../../../../shared/bots/bot-item-description-snippet'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import { BotItemSchema } from '../../../../../shared/bots/bot-item-schema'

const commentOnBotItem = vi.hoisted(() => vi.fn())
const hostOffline = vi.hoisted(() => ({ value: false }))

vi.mock('./use-bot-items', () => ({
  commentOnBotItem,
  setBotItemsStatus: vi.fn()
}))
vi.mock('../bot-host-capability', () => ({
  botHostTakes: () => true
}))
vi.mock('@/lib/bot-host-views', () => ({
  useBotHostOffline: () => hostOffline.value
}))

import type { Translate } from '@/i18n/use-translate'
import { BotItemHoverCard } from './BotItemHoverCard'
import { botItemWaitingCard } from './bot-item-waiting-card'
import { formatBotItemSnoozeTime } from './bot-item-snooze-time'

const NOW = Date.parse('2026-12-20T12:00:00Z')

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: 'bot-a',
    name: 'Lead',
    hostId: 'local',
    folder: 'lead',
    folderWorkspaceId: 'fw-lead',
    agent: 'codex',
    avatar: null,
    paused: false,
    permissionMode: 'ask',
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    chatSessionId: 'chat-home',
    linear: null,
    github: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides
  }
}

beforeEach(() => {
  hostOffline.value = false
  commentOnBotItem.mockReset()
  commentOnBotItem.mockResolvedValue({ eventId: 'e99' })
})

afterEach(() => {
  cleanup()
  localStorage.clear()
})

it('sends the same answer as the item question card when clicking an option and closes on delivery', async () => {
  let resolvePost!: (value: { eventId: string }) => void
  commentOnBotItem.mockImplementation(
    () =>
      new Promise<{ eventId: string }>((resolve) => {
        resolvePost = resolve
      })
  )
  const bot = makeBot()
  const onOpen = vi.fn()
  const onClose = vi.fn()
  const item: BotItem = makeTestBotItem(101, {
    uid: 'uid-single-1',
    title: 'Choose the rollout window for the desktop preview release',
    status: 'needs_you',
    lastEventId: 'e10',
    question: {
      eventId: 'e10',
      text: 'Which window should we use?',
      gist: 'Two windows are open.',
      decisions: [
        {
          question: 'Which rollout window?',
          replies: [
            { label: 'Wait until Monday', recommended: false },
            { label: 'Ship today at 2 PM', recommended: true }
          ]
        }
      ]
    }
  })

  render(
    <BotItemHoverCard
      bot={bot}
      item={item}
      question={item.question}
      waitingCard={null}
      wait={null}
      onOpen={onOpen}
      onClose={onClose}
    />
  )

  const buttons = screen.getAllByRole('button')
  // Recommended option is ordered first (same as BotItemQuickReplyRows), with faint --muted tint.
  expect(buttons.map((b) => b.textContent)).toEqual(['Ship today at 2 PM', 'Wait until Monday'])
  expect(buttons[0]!.className).toContain('var(--muted)')
  expect(screen.queryByRole('textbox')).toBeNull()

  fireEvent.click(buttons[0]!)

  await vi.waitFor(() => expect(commentOnBotItem).toHaveBeenCalledTimes(1))
  expect(commentOnBotItem).toHaveBeenCalledWith(
    bot,
    'uid-single-1',
    'Ship today at 2 PM',
    [],
    expect.any(String),
    'e10',
    false,
    undefined,
    undefined
  )
  // Buttons stay disabled while sending; card closes once delivered.
  expect(buttons.every((button) => button.hasAttribute('disabled'))).toBe(true)
  expect(onClose).not.toHaveBeenCalled()

  await act(async () => {
    resolvePost({ eventId: 'e11' })
  })
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  expect(onOpen).not.toHaveBeenCalled()
})

it('steps through multi-question asks in place with fixed grid height and sends all answers once', async () => {
  const bot = makeBot()
  const onClose = vi.fn()
  const item: BotItem = makeTestBotItem(102, {
    uid: 'uid-multi-1',
    title: 'Two questions before tagging the next beta build',
    status: 'needs_you',
    lastEventId: 'e20',
    question: {
      eventId: 'e20',
      text: 'Two quick calls.',
      decisions: [
        {
          question: 'Merge the release notes wording?',
          replies: [
            { label: 'Merge', recommended: false },
            { label: 'Hold', recommended: false }
          ]
        },
        {
          question: 'Include the retry safeguard fix first?',
          replies: [
            { label: 'Include fix, then tag', recommended: true },
            { label: 'Tag as is', recommended: false },
            { label: 'Wait for nightly', recommended: false },
            { label: 'Drop this build', recommended: false }
          ]
        }
      ]
    }
  })

  render(
    <BotItemHoverCard
      bot={bot}
      item={item}
      question={item.question}
      waitingCard={null}
      wait={null}
      onOpen={vi.fn()}
      onClose={onClose}
    />
  )

  const stepsGrid = document.querySelector<HTMLElement>('[data-bot-item-hover-steps]')!
  expect(stepsGrid.className).toContain('grid')
  const stepLayers = Array.from(stepsGrid.querySelectorAll<HTMLElement>(':scope > div'))
  expect(stepLayers).toHaveLength(2)
  // Both steps occupy the same CSS grid cell so card height stays invariant across steps.
  for (const layer of stepLayers) {
    expect(layer.className).toContain('col-start-1')
    expect(layer.className).toContain('row-start-1')
  }
  expect(stepLayers[0]!.dataset.stepActive).toBe('true')
  expect(stepLayers[1]!.dataset.stepActive).toBe('false')
  expect(stepLayers[1]!.getAttribute('aria-hidden')).toBe('true')
  expect(stepLayers[1]!.querySelectorAll('button')).toHaveLength(0)

  // Step 1 shows 1/2 and only step 1's clickable options.
  expect(stepLayers[0]!.querySelector('[data-bot-item-hover-step]')?.textContent).toBe('1/2')
  expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Merge', 'Hold'])

  fireEvent.click(screen.getByRole('button', { name: 'Merge' }))

  // Holding Q1 must NOT post yet; Q2 appears in place with 2/2 and no previous-pick summary.
  expect(commentOnBotItem).not.toHaveBeenCalled()
  expect(stepLayers[0]!.dataset.stepActive).toBe('false')
  expect(stepLayers[1]!.dataset.stepActive).toBe('true')
  expect(stepLayers[1]!.querySelector('[data-bot-item-hover-step]')?.textContent).toBe('2/2')
  expect(stepLayers[1]!.textContent).not.toContain('Merge')
  expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual([
    'Include fix, then tag',
    'Tag as is',
    'Wait for nightly',
    'Drop this build'
  ])

  fireEvent.click(screen.getByRole('button', { name: 'Include fix, then tag' }))

  await vi.waitFor(() => expect(commentOnBotItem).toHaveBeenCalledTimes(1))
  expect(commentOnBotItem).toHaveBeenCalledWith(
    bot,
    'uid-multi-1',
    'Merge the release notes wording? → Merge\nInclude the retry safeguard fix first? → Include fix, then tag',
    [],
    expect.any(String),
    'e20',
    false,
    undefined,
    undefined
  )
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
})

it('opens the item when clicking a free-text question with no options', () => {
  const onOpen = vi.fn()
  const onClose = vi.fn()
  const item = makeTestBotItem(103, {
    uid: 'uid-free-1',
    title: 'Provide the release version number',
    status: 'needs_you',
    question: {
      eventId: 'e30',
      text: 'Which version number should we publish?',
      decisions: [{ question: 'Which version number should we publish?', replies: [] }]
    }
  })

  render(
    <BotItemHoverCard
      bot={makeBot()}
      item={item}
      question={item.question}
      waitingCard={null}
      wait={null}
      onOpen={onOpen}
      onClose={onClose}
    />
  )

  expect(screen.queryByRole('textbox')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Which version number should we publish?' }))
  expect(onClose).toHaveBeenCalledTimes(1)
  expect(onOpen).toHaveBeenCalledTimes(1)
  expect(commentOnBotItem).not.toHaveBeenCalled()
})

it('shows the full title and 3-line clamped description on non-Needs-you cards, and adds title to Waiting cards', () => {
  const longDesc =
    '**Update** [checkout flow](https://example.com) so retries preserve idempotency keys across reconnects and avoid duplicate charges when a worker restarts.'
  const snippet = botItemDescriptionSnippet(longDesc)
  expect(snippet).toBe(
    'Update checkout flow so retries preserve idempotency keys across reconnects and avoid duplicate charges when a worker restarts.'
  )
  expect(botItemDescriptionSnippet('word '.repeat(200)).length).toBeLessThanOrEqual(
    BOT_ITEM_DESCRIPTION_SNIPPET_LIMIT
  )

  const parsed = BotItemSchema.parse(
    makeTestBotItem(104, {
      status: 'working',
      description: null,
      descriptionSnippet: snippet
    })
  )
  expect(parsed.descriptionSnippet).toBe(snippet)

  for (const status of ['working', 'done', 'planned'] as const) {
    const item = makeTestBotItem(105, {
      status,
      title: `Full unwrapped title for ${status} item`,
      description: null,
      descriptionSnippet: snippet
    })
    const { unmount } = render(
      <BotItemHoverCard
        item={item}
        question={null}
        waitingCard={null}
        wait={null}
        onOpen={vi.fn()}
        onClose={vi.fn()}
      />
    )
    expect(screen.getByText(`Full unwrapped title for ${status} item`).className).not.toContain(
      'truncate'
    )
    const desc = screen.getByText(snippet)
    expect(desc.className).toContain('line-clamp-3')
    unmount()
  }

  // Waiting row with linked automation keeps heading + note and adds the full title.
  const waitingItem = makeTestBotItem(106, {
    status: 'waiting',
    title: 'Wait for release signing and notarization checks',
    wait: { text: 'CI checks rerunning on PR #48061.', at: NOW - 60_000 },
    links: [
      {
        kind: 'automation',
        ref: 'wait-ci',
        name: 'PR checks',
        active: true,
        on: [{ source: 'github', event: 'ci_finished' }],
        wakesAt: NOW + 30 * 60_000
      }
    ]
  })
  const t: Translate = (_k, fallback, vars) =>
    fallback.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(vars?.[key] ?? ''))
  const waitingCard = botItemWaitingCard(waitingItem, NOW, t, formatBotItemSnoozeTime)
  render(
    <BotItemHoverCard
      item={waitingItem}
      question={null}
      waitingCard={waitingCard}
      wait={waitingItem.wait}
      onOpen={vi.fn()}
      onClose={vi.fn()}
    />
  )
  expect(screen.getByText('Wait for release signing and notarization checks')).toBeTruthy()
  expect(screen.getByText(waitingCard!.heading)).toBeTruthy()
  expect(screen.getByText('CI checks rerunning on PR #48061.')).toBeTruthy()
})

it('matches item-view answer permissions for shared-bot teammates, teammate items, and offline read-only state', async () => {
  const question: NonNullable<BotItem['question']> = {
    eventId: 'e40',
    text: 'Approve this change?',
    decisions: [
      {
        question: 'Approve this change?',
        replies: [
          { label: 'Approve', recommended: true },
          { label: 'Hold', recommended: false }
        ]
      }
    ]
  }

  // 1. Offline host disables options (matching <fieldset disabled={offline}> in BotItemPane).
  const offlineItem = makeTestBotItem(201, {
    uid: 'uid-offline-1',
    status: 'needs_you',
    question
  })
  const first = render(
    <BotItemHoverCard
      bot={makeBot()}
      item={offlineItem}
      question={question}
      waitingCard={null}
      wait={null}
      offline
      onOpen={vi.fn()}
      onClose={vi.fn()}
    />
  )
  expect(screen.getByRole('button', { name: 'Approve' }).hasAttribute('disabled')).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
  expect(commentOnBotItem).not.toHaveBeenCalled()
  first.unmount()

  // 2. Shared-bot teammate (bot.shareViewer set) can answer, matching BotActivityPanel & BotItemView.
  const sharedBot = makeBot({
    shareViewer: {
      accountId: 'acct-alice',
      ownerName: 'Sam',
      teammates: [{ accountId: 'acct-alice', name: 'Alice' }]
    }
  })
  const teammateItem = makeTestBotItem(202, {
    uid: 'uid-shared-1',
    status: 'needs_you',
    people: [{ accountId: 'acct-alice', name: 'Alice' }],
    question
  })
  const second = render(
    <BotItemHoverCard
      bot={sharedBot}
      item={teammateItem}
      question={question}
      waitingCard={null}
      wait={null}
      onOpen={vi.fn()}
      onClose={vi.fn()}
    />
  )
  fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
  await vi.waitFor(() => expect(commentOnBotItem).toHaveBeenCalledTimes(1))
  expect(commentOnBotItem).toHaveBeenCalledWith(
    sharedBot,
    'uid-shared-1',
    'Approve',
    [],
    expect.any(String),
    'e40',
    false,
    undefined,
    undefined
  )
  second.unmount()

  // 3. Owner viewing a teammate's item can also answer, matching BotItemView.
  commentOnBotItem.mockClear()
  const ownerBot = makeBot()
  const ownersTeammateItem = makeTestBotItem(203, {
    uid: 'uid-teammate-1',
    status: 'needs_you',
    people: [{ accountId: 'acct-bob', name: 'Bob' }],
    question
  })
  const third = render(
    <BotItemHoverCard
      bot={ownerBot}
      item={ownersTeammateItem}
      question={question}
      waitingCard={null}
      wait={null}
      onOpen={vi.fn()}
      onClose={vi.fn()}
    />
  )
  fireEvent.click(screen.getByRole('button', { name: 'Hold' }))
  await vi.waitFor(() => expect(commentOnBotItem).toHaveBeenCalledTimes(1))
  expect(commentOnBotItem).toHaveBeenCalledWith(
    ownerBot,
    'uid-teammate-1',
    'Hold',
    [],
    expect.any(String),
    'e40',
    false,
    undefined,
    undefined
  )
  third.unmount()

  // 4. Without a bot context (read-only caller), options stay disabled.
  commentOnBotItem.mockClear()
  render(
    <BotItemHoverCard
      item={ownersTeammateItem}
      question={question}
      waitingCard={null}
      wait={null}
      onOpen={vi.fn()}
      onClose={vi.fn()}
    />
  )
  expect(screen.getByRole('button', { name: 'Approve' }).hasAttribute('disabled')).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
  expect(commentOnBotItem).not.toHaveBeenCalled()
})
