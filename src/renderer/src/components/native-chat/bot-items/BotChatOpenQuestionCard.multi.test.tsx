// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as BotItemsModule from '@/components/bots/items/use-bot-items'
import {
  botItemCommentDraftScope,
  botItemReplyTargetDrafts
} from '@/components/bots/items/bot-item-comment-draft'
import { botItemHeldAnswersScope } from '@/components/bots/items/bot-item-held-answers'
import { useBotItemQuestionSteps } from '@/components/bots/items/use-bot-item-question-steps'
import { updateNativeChatComposerDraft } from '../drafts/native-chat-composer-draft-store'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { Bot } from '../../../../../shared/bot-types'
import { botItemAskText, botItemQuestionView } from '../../../../../shared/bots/bot-item-ask'
import type { BotItem, BotItemEvent } from '../../../../../shared/bots/bot-items'
import { botItemReplyTargetKey } from '../../../../../shared/bots/bot-item-reply-target'
import { WorkerDockRoster } from '../tools/tasks/dock/WorkerDockRoster'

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
  id: 'agent-multi',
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

function makeMultiAskItem(
  number: number,
  title: string,
  questions: { prompt: string; options: { label: string }[]; recommended?: number }[]
): { item: BotItem; event: BotItemEvent } {
  const ask = { context: 'Two decisions needed.', questions }
  const eventId = `e${number}`
  const text = botItemAskText(ask)
  const event: BotItemEvent = {
    id: eventId,
    kind: 'commented',
    actor: { kind: 'bot', botId: BOT.id, chatId: BOT.chatSessionId! },
    data: { text, ask },
    at: NOW + number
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
    lastActivityAt: NOW + number,
    createdAt: NOW,
    updatedAt: NOW + number,
    closedAt: null
  }
  return { item, event }
}

beforeEach(() => {
  host.showBotItem.mockReset()
  host.commentOnBotItem.mockReset()
  host.commentOnBotItem.mockResolvedValue({ eventId: 'e999' })
})

afterEach(cleanup)

it('keeps a partly answered multi-question item in the pill with its remaining open question until all lines are answered', async () => {
  const multi = makeMultiAskItem(901, 'Rollout plan', [
    {
      prompt: 'Which region first?',
      options: [{ label: 'US-East' }, { label: 'EU-West' }],
      recommended: 0
    },
    {
      prompt: 'Enable canary alerts?',
      options: [{ label: 'Yes, alert Slack' }, { label: 'No alerts yet' }],
      recommended: 0
    }
  ])
  host.showBotItem.mockResolvedValue({ item: multi.item, events: [multi.event] })
  const onAnswered = vi.fn()

  function Harness() {
    const [expanded, setExpanded] = useState(true)
    const [openItems, setOpenItems] = useState<BotItem[]>([multi.item])
    return (
      <WorkerDockRoster
        identities={[]}
        rows={new Map()}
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
                onAnswered: (uid, eventId) => {
                  onAnswered(uid, eventId)
                  setOpenItems((prev) => prev.filter((item) => item.uid !== uid))
                }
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
  await act(async () => {})

  // Question-only panel keeps a valid aria-controls target matching the pill.
  const pill = container.querySelector<HTMLButtonElement>('[data-worker-dock-pill]')!
  const controlledId = pill.getAttribute('aria-controls')
  expect(controlledId).toBeTruthy()
  expect(document.getElementById(controlledId!)).not.toBeNull()

  // Pick Q1, then press Send (partial send leaving Q2 unanswered).
  host.commentOnBotItem.mockResolvedValueOnce({ eventId: 'e902' })
  fireEvent.click(screen.getByRole('button', { name: /US-East/ }))
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  })

  // Partial send posts Q1, does NOT mark the item answered, and keeps it in the pill with Q2 open.
  expect(host.commentOnBotItem).toHaveBeenCalledTimes(1)
  expect(onAnswered).not.toHaveBeenCalled()
  expect(container.querySelector('[data-bot-question-pill-count]')?.textContent).toBe('1')
  expect(screen.getByText('Enable canary alerts?')).toBeTruthy()

  // Host confirms the partial answer comment while Q2 stays open, then user answers Q2.
  const partialAnswerEvent: BotItemEvent = {
    id: 'e902',
    kind: 'commented',
    actor: { kind: 'owner' },
    data: { text: 'Which region first? → US-East', answers: 'e901' },
    at: NOW + 950
  }
  host.showBotItem.mockResolvedValue({
    item: multi.item,
    events: [multi.event, partialAnswerEvent]
  })
  await act(async () => {
    emitBotsChangedWindowEvent('local', { kinds: ['items'], botIds: [BOT.id] })
  })
  // Answering Q2 completes the ask and clears the item from the pill.
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /Yes, alert Slack/ }))
  })
  expect(onAnswered).toHaveBeenCalledWith('item-901', 'e901')
  expect(container.querySelector('[data-bot-question-pill-count]')).toBeNull()
})

it('supports in-place Change on free-text multi-question picks and ignores unrelated Items-page drafts', async () => {
  const multi = makeMultiAskItem(902, 'Release notes & tag', [
    { prompt: 'Release tag name?', options: [] },
    {
      prompt: 'Publish draft notes?',
      options: [{ label: 'Publish now' }, { label: 'Keep as draft' }],
      recommended: 0
    }
  ])
  host.showBotItem.mockResolvedValue({ item: multi.item, events: [multi.event] })

  // Seed an unrelated draft in the Items page's comment box for this item; popover must ignore it.
  const boxScope = botItemCommentDraftScope(BOT, multi.item.uid)
  updateNativeChatComposerDraft(
    boxScope,
    { text: 'Unrelated draft on Items page', images: [] },
    'deferred'
  )
  // Seed clean held answers scope.
  updateNativeChatComposerDraft(
    botItemHeldAnswersScope(BOT, multi.item.uid, 'e902'),
    { text: '', images: [] },
    'deferred'
  )

  const onAnswered = vi.fn()
  render(
    <TooltipProvider>
      <WorkerDockRoster
        identities={[]}
        rows={new Map()}
        visible
        expanded
        onExpandedChange={() => {}}
        pending={new Set()}
        onOpen={() => {}}
        onAction={() => {}}
        onClearAll={() => {}}
        botQuestions={{ bot: BOT, items: [multi.item], onAnswered }}
      />
    </TooltipProvider>
  )
  await act(async () => {})

  // Type free-text answer for Q1 and press Enter to hold it.
  const input = screen.getByLabelText<HTMLInputElement>('Other answer')
  fireEvent.change(input, { target: { value: 'v2.1.0-rc1' } })
  fireEvent.keyDown(input, { key: 'Enter' })

  // Q1 folds and offers Change; clicking Change reopens Q1 in-place with the prior text restored.
  const changeButton = screen.getByRole('button', { name: /Change answer/i })
  fireEvent.click(changeButton)
  const reopenedInput = screen.getByLabelText<HTMLInputElement>('Other answer')
  expect(reopenedInput.value).toBe('v2.1.0-rc1')

  // Update Q1 and hold it again, then pick Q2 -> auto-sends both despite the Items-page draft.
  fireEvent.change(reopenedInput, { target: { value: 'v2.1.0-rc2' } })
  fireEvent.keyDown(reopenedInput, { key: 'Enter' })
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /Publish now/ }))
  })

  expect(host.commentOnBotItem).toHaveBeenCalledTimes(1)
  expect(host.commentOnBotItem.mock.calls[0]?.[2]).toContain('v2.1.0-rc2')
  expect(host.commentOnBotItem.mock.calls[0]?.[2]).toContain('Publish now')
  expect(onAnswered).toHaveBeenCalledWith('item-902', 'e902')

  // Clean up test draft.
  updateNativeChatComposerDraft(boxScope, { text: '', images: [] }, 'deferred')
})

it('preserves an Items-page draft reply target when the popover opens and answers the same item', async () => {
  const multi = makeMultiAskItem(903, 'Canary deploy', [
    {
      prompt: 'Roll out to staging first?',
      options: [{ label: 'Staging first' }, { label: 'Straight to prod' }],
      recommended: 0
    },
    {
      prompt: 'Notify release channel?',
      options: [{ label: 'Notify channel' }, { label: 'Stay quiet' }],
      recommended: 0
    }
  ])
  host.showBotItem.mockResolvedValue({ item: multi.item, events: [multi.event] })

  const boxScope = botItemCommentDraftScope(BOT, multi.item.uid)
  const targetKey = botItemReplyTargetKey(boxScope)
  botItemReplyTargetDrafts.write(targetKey, '')
  updateNativeChatComposerDraft(boxScope, { text: '', images: [] }, 'deferred')
  updateNativeChatComposerDraft(
    botItemHeldAnswersScope(BOT, multi.item.uid, 'e903'),
    { text: '', images: [] },
    'deferred'
  )

  // Mount the real Items-page hook and start typing a draft while Q1 (e903:0) is open.
  const pageSend = vi.fn()
  const page = renderHook(() =>
    useBotItemQuestionSteps(BOT, multi.item, [multi.event], pageSend, [], true)
  )
  expect(page.result.current.waitingLine?.id).toBe('e903:0')
  act(() => {
    updateNativeChatComposerDraft(
      boxScope,
      { text: 'Half-written staging note', images: [] },
      'deferred'
    )
  })
  expect(page.result.current.waitingLine?.id).toBe('e903:0')
  const storedBefore = botItemReplyTargetDrafts.read(targetKey)
  expect(storedBefore).toContain('e903:0')

  // Open the popover for the same item beside the Items page: target must stay intact.
  const popover = render(
    <TooltipProvider>
      <WorkerDockRoster
        identities={[]}
        rows={new Map()}
        visible
        expanded
        onExpandedChange={() => {}}
        pending={new Set()}
        onOpen={() => {}}
        onAction={() => {}}
        onClearAll={() => {}}
        botQuestions={{ bot: BOT, items: [multi.item], onAnswered: () => {} }}
      />
    </TooltipProvider>
  )
  await act(async () => {})
  expect(page.result.current.waitingLine?.id).toBe('e903:0')
  expect(botItemReplyTargetDrafts.read(targetKey)).toBe(storedBefore)

  // Answer in the popover (pick Q1 and partial Send): Items-page draft keeps its bound target.
  fireEvent.click(screen.getByRole('button', { name: /Staging first/ }))
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  })
  expect(host.commentOnBotItem).toHaveBeenCalledTimes(1)
  expect(page.result.current.waitingLine?.id).toBe('e903:0')
  expect(botItemReplyTargetDrafts.read(targetKey)).toBe(storedBefore)

  // Also verify reopening the Items page afterwards still sees the draft bound to e903:0.
  popover.unmount()
  page.unmount()
  const reopened = renderHook(() =>
    useBotItemQuestionSteps(BOT, multi.item, [multi.event], pageSend, [], true)
  )
  expect(reopened.result.current.waitingLine?.id).toBe('e903:0')
  reopened.unmount()

  // Clean up test draft & target store.
  botItemReplyTargetDrafts.write(targetKey, '')
  updateNativeChatComposerDraft(boxScope, { text: '', images: [] }, 'deferred')
})
