// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import { botItemDescriptionSnippet } from '../../../../../shared/bots/bot-item-description-snippet'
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
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '../../native-chat/drafts/native-chat-composer-draft-store'
import { botItemCommentDraftScope } from './bot-item-comment-draft'
import { BotItemHoverCard } from './BotItemHoverCard'
import { BotItemRow } from './BotItemRow'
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
  expect(buttons.map((b) => b.textContent)).toEqual(['Ship today at 2 PM', 'Wait until Monday'])
  expect(
    buttons[0]!.querySelector('[title="Recommended"] svg[aria-label="Recommended"]')
  ).not.toBeNull()
  expect(buttons[1]!.querySelector('[title="Recommended"]')).toBeNull()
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
  expect(buttons.every((button) => button.hasAttribute('disabled'))).toBe(true)
  expect(onClose).not.toHaveBeenCalled()

  await act(async () => {
    resolvePost({ eventId: 'e11' })
  })
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  expect(onOpen).not.toHaveBeenCalled()
})

it('keeps options disabled after a failed single-question send so the item Retry card owns resend', async () => {
  commentOnBotItem.mockRejectedValueOnce(new Error('network error'))
  const bot = makeBot()
  const item: BotItem = makeTestBotItem(111, {
    uid: 'uid-failed-1',
    title: 'Retry failed answer cleanly',
    status: 'needs_you',
    lastEventId: 'e15',
    question: {
      eventId: 'e15',
      text: 'Proceed?',
      decisions: [
        {
          question: 'Proceed?',
          replies: [
            { label: 'Yes', recommended: true },
            { label: 'No', recommended: false }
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
      onClose={vi.fn()}
    />
  )

  fireEvent.click(screen.getByRole('button', { name: /^Yes/ }))
  await vi.waitFor(() => expect(commentOnBotItem).toHaveBeenCalledTimes(1))

  // Even after the promise rejects and marks the pending entry failed, options stay disabled.
  await act(async () => {
    await Promise.resolve()
  })
  expect(screen.getAllByRole('button').every((b) => b.hasAttribute('disabled'))).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'No' }))
  expect(commentOnBotItem).toHaveBeenCalledTimes(1)
})

it('steps through multi-question asks in place with stacked inert layers and sends all answers once', async () => {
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

  const stepLayers = Array.from(
    document.querySelectorAll<HTMLElement>('[data-bot-item-hover-steps] > div')
  )
  expect(stepLayers).toHaveLength(2)
  expect(stepLayers[0]!.dataset.stepActive).toBe('true')
  expect(stepLayers[1]!.dataset.stepActive).toBe('false')
  expect(stepLayers[1]!.hasAttribute('inert')).toBe(true)
  expect(stepLayers[1]!.getAttribute('aria-hidden')).toBe('true')

  expect(stepLayers[0]!.querySelector('[data-bot-item-hover-step]')?.textContent).toBe('1/2')
  expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Merge', 'Hold'])

  fireEvent.click(screen.getByRole('button', { name: 'Merge' }))

  expect(commentOnBotItem).not.toHaveBeenCalled()
  expect(stepLayers[0]!.dataset.stepActive).toBe('false')
  expect(stepLayers[0]!.hasAttribute('inert')).toBe(true)
  expect(stepLayers[1]!.dataset.stepActive).toBe('true')
  expect(stepLayers[1]!.hasAttribute('inert')).toBe(false)
  expect(stepLayers[1]!.querySelector('[data-bot-item-hover-step]')?.textContent).toBe('2/2')
  expect(stepLayers[1]!.textContent).not.toContain('Merge')
  expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual([
    'Include fix, then tag',
    'Tag as is',
    'Wait for nightly',
    'Drop this build'
  ])

  fireEvent.click(screen.getByRole('button', { name: /^Include fix, then tag/ }))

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

it('opens the item instead of re-asking lines when a multi-question ask is partially answered or free-text only', () => {
  const bot = makeBot()
  for (const question of [
    {
      eventId: 'e30',
      text: 'Which version number should we publish?',
      decisions: [{ question: 'Which version number should we publish?', replies: [] }]
    },
    {
      eventId: 'e31',
      text: 'Two calls, one already answered.',
      gist: 'Two calls, one already answered.',
      partiallyAnswered: true as const,
      decisions: [
        { question: 'Merge wording?', replies: [{ label: 'Merge', recommended: true }] },
        { question: 'Tag build?', replies: [{ label: 'Tag', recommended: false }] }
      ]
    }
  ]) {
    const onOpen = vi.fn()
    const onClose = vi.fn()
    const item = makeTestBotItem(103, {
      uid: `uid-${question.eventId}`,
      title: 'Open item for special asks',
      status: 'needs_you',
      question
    })
    const { unmount } = render(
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
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Merge' })).toBeNull()
    fireEvent.click(screen.getByRole('button'))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(commentOnBotItem).not.toHaveBeenCalled()
    unmount()
  }
})

it('shows the title and bounded descriptionSnippet on non-Needs-you cards and adds title to Waiting cards', () => {
  const bot = makeBot()
  const longDesc =
    '**Update** [checkout flow](https://example.com) so retries preserve idempotency keys across reconnects and avoid duplicate charges when a worker restarts.'
  const snippet = botItemDescriptionSnippet(longDesc)
  expect(snippet).toBe(
    'Update checkout flow so retries preserve idempotency keys across reconnects and avoid duplicate charges when a worker restarts.'
  )
  expect(botItemDescriptionSnippet('word '.repeat(200)).length).toBeLessThanOrEqual(240)
  expect(
    botItemDescriptionSnippet(`[Guide](https://example.com/${'a'.repeat(500)}) Release notes.`)
  ).toBe('Guide Release notes.')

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
        bot={bot}
        item={item}
        question={null}
        waitingCard={null}
        wait={null}
        onOpen={vi.fn()}
        onClose={vi.fn()}
      />
    )
    expect(screen.getByText(`Full unwrapped title for ${status} item`)).toBeTruthy()
    expect(screen.getByText(snippet)).toBeTruthy()
    unmount()
  }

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
      bot={bot}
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

it('matches item-view answer permissions for offline host, shared-bot teammates, and teammate items', async () => {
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

  // Offline host disables options via useBotHostOffline.
  hostOffline.value = true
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
      onOpen={vi.fn()}
      onClose={vi.fn()}
    />
  )
  expect(screen.getByRole('button', { name: /^Approve/ }).hasAttribute('disabled')).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: /^Approve/ }))
  expect(commentOnBotItem).not.toHaveBeenCalled()
  first.unmount()

  // Shared-bot teammate (bot.shareViewer set) can answer.
  hostOffline.value = false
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
  fireEvent.click(screen.getByRole('button', { name: /^Approve/ }))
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

  // Owner viewing a teammate's item can also answer.
  commentOnBotItem.mockClear()
  const ownerBot = makeBot()
  const ownersTeammateItem = makeTestBotItem(203, {
    uid: 'uid-teammate-1',
    status: 'needs_you',
    people: [{ accountId: 'acct-bob', name: 'Bob' }],
    question
  })
  render(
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
})

it('opens the item without discarding an existing composer draft when the final multi-question pick stays held', () => {
  const bot = makeBot()
  const onOpen = vi.fn()
  const onClose = vi.fn()
  const uid = 'uid-held-draft-1'
  const draftScope = botItemCommentDraftScope(bot, uid)

  const item: BotItem = makeTestBotItem(301, {
    uid,
    title: 'Two-part release check with composer draft',
    status: 'needs_you',
    lastEventId: 'e50',
    question: {
      eventId: 'e50',
      text: 'Two questions.',
      decisions: [
        {
          question: 'Merge wording?',
          replies: [
            { label: 'Merge', recommended: true },
            { label: 'Hold', recommended: false }
          ]
        },
        {
          question: 'Tag build?',
          replies: [
            { label: 'Tag', recommended: true },
            { label: 'Wait', recommended: false }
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

  act(() => {
    updateNativeChatComposerDraft(draftScope, { text: 'Need extra detail for step 1' }, 'immediate')
  })
  fireEvent.click(screen.getByRole('button', { name: /^Merge/ }))
  expect(onOpen).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: /^Tag/ }))

  expect(commentOnBotItem).not.toHaveBeenCalled()
  expect(onClose).toHaveBeenCalledTimes(1)
  expect(onOpen).toHaveBeenCalledTimes(1)
  expect(readNativeChatComposerDraft(draftScope).text).toBe('Need extra detail for step 1')
  updateNativeChatComposerDraft(draftScope, { text: '' }, 'immediate')
})

it('reaches and answers hover-card options by keyboard through BotItemRow and restores focus on Escape', async () => {
  const bot = makeBot()
  const item: BotItem = makeTestBotItem(302, {
    uid: 'uid-kb-row-1',
    title: 'Approve nightly release cut',
    status: 'needs_you',
    lastEventId: 'e60',
    question: {
      eventId: 'e60',
      text: 'Cut tonight?',
      decisions: [
        {
          question: 'Cut tonight?',
          replies: [
            { label: 'Cut tonight', recommended: true },
            { label: 'Skip tonight', recommended: false }
          ]
        }
      ]
    }
  })

  render(
    <TooltipProvider>
      <BotItemRow
        bot={bot}
        item={item}
        stale={false}
        snoozing={{ snooze: vi.fn(), pick: vi.fn(), dialog: null }}
        unseen={false}
        selected={false}
        selecting={false}
        now={NOW}
        onSelect={vi.fn()}
        onAction={vi.fn()}
      />
    </TooltipProvider>
  )

  const rowButton = document.querySelector<HTMLButtonElement>('[data-bot-item-open]')!
  act(() => {
    rowButton.focus()
    fireEvent.keyDown(rowButton, { key: 'ArrowLeft', bubbles: true, cancelable: true })
  })

  const recommended = await screen.findByRole('button', { name: /^Cut tonight/ })
  const plain = screen.getByRole('button', { name: 'Skip tonight' })
  expect(recommended.tabIndex).toBeGreaterThanOrEqual(0)
  expect(plain.tabIndex).toBeGreaterThanOrEqual(0)
  expect(document.activeElement).toBe(recommended)

  await act(async () => {
    fireEvent.keyDown(recommended, { key: 'Escape', bubbles: true, cancelable: true })
    await Promise.resolve()
  })
  expect(screen.queryByRole('button', { name: /^Cut tonight/ })).toBeNull()
  expect(document.activeElement).toBe(rowButton)

  act(() => {
    fireEvent.keyDown(rowButton, { key: 'ArrowLeft', bubbles: true, cancelable: true })
  })
  const answerButton = await screen.findByRole('button', { name: /^Cut tonight/ })
  fireEvent.click(answerButton)
  await vi.waitFor(() => expect(commentOnBotItem).toHaveBeenCalledTimes(1))
  expect(commentOnBotItem).toHaveBeenCalledWith(
    bot,
    'uid-kb-row-1',
    'Cut tonight',
    [],
    expect.any(String),
    'e60',
    false,
    undefined,
    undefined
  )
})
