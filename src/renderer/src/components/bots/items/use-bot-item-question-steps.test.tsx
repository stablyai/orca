// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import { botItemHeldAnswer } from '../../../../../shared/bots/bot-item-held-answers'
import { botItemAskText } from '../../../../../shared/bots/bot-item-ask'
import type {
  BotItem,
  BotItemCommentSkill,
  BotItemEvent
} from '../../../../../shared/bots/bot-items'
import type {
  BotItemPendingComment,
  BotItemPendingIntent
} from '../../../../../shared/bots/bot-item-pending-comments'
import { botItemRefusedReplyText } from '../../../../../shared/bots/bot-item-refused-reply'
import { startBotItemReplyDraft } from '../../../../../shared/bots/bot-item-reply-target'
import { updateNativeChatComposerDraft } from '../../native-chat/drafts/native-chat-composer-draft-store'
import { readNativeChatDraftCache } from '../../native-chat/drafts/native-chat-draft-views'
import { botItemCommentDraftScope, botItemReplyTargetDrafts } from './bot-item-comment-draft'
import { botItemHeldAnswersScope, returnBotItemHeldAnswer } from './bot-item-held-answers'
import { useBotItemQuestionSteps } from './use-bot-item-question-steps'

afterEach(cleanup)

const NOW = 1_800_000_000_000
const HOSTS = 'Use these hostnames?'
const GO = 'Go ahead without a separate OK?'
const PLAN = 'Post the plan first?'
const ask = {
  questions: [HOSTS, GO, PLAN].map((prompt) => ({
    prompt,
    options: [{ label: 'Yes' }, { label: 'No' }]
  }))
}

// An item asking three questions, with its ask's comment as the host stores and reads it.
const asking: BotItemEvent = {
  id: 'e2',
  kind: 'commented',
  actor: { kind: 'bot', botId: 'agent', chatId: 'chat' },
  data: { text: botItemAskText(ask), ask },
  at: NOW
}
const item: BotItem = {
  uid: 'item-1',
  number: 1,
  owner: { botId: 'agent', name: null },
  title: 'Ship it',
  description: null,
  doneMeans: null,
  status: 'needs_you',
  chat: { id: 'chat', kind: 'home', title: null },
  madeBy: null,
  question: { eventId: 'e2', text: botItemAskText(ask) },
  closeNote: null,
  wait: null,
  links: [],
  version: 2,
  lastEventId: 'e3',
  othersLastEventId: 'e3',
  snoozedUntil: null,
  lastActivityAt: NOW,
  createdAt: NOW,
  updatedAt: NOW,
  closedAt: null
}
const bot: Bot = {
  id: 'agent',
  name: 'Agent',
  hostId: 'local',
  folder: 'agent',
  folderWorkspaceId: 'fw-agent',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'chat',
  createdAt: NOW,
  updatedAt: NOW
}

const NO_PENDING: readonly BotItemPendingComment[] = []

// The item view's hook over `ask`, with every comment it posts to the host: each one wakes the agent.
function steps(uid: string, own = asking, shown = item) {
  const posted: {
    text: string
    paths: readonly string[]
    questionId?: string
    plain?: boolean
    skills?: readonly BotItemCommentSkill[]
    skipped?: readonly number[]
    intent?: BotItemPendingIntent
  }[] = []
  const send = (
    text: string,
    paths: readonly string[] = [],
    questionId?: string,
    plain?: boolean,
    skills?: readonly BotItemCommentSkill[],
    skipped?: readonly number[],
    intent?: BotItemPendingIntent
  ): void => {
    posted.push({ text, paths, questionId, plain, skills, skipped, intent })
  }
  // Its own item, so answers held on this device by another case don't carry over.
  const initialProps: {
    pending: readonly BotItemPendingComment[]
    events?: readonly BotItemEvent[]
    item?: BotItem
  } = { pending: NO_PENDING }
  const hook = renderHook(
    ({ pending, events = [own], item: currentItem = shown }) =>
      useBotItemQuestionSteps(bot, { ...currentItem, uid }, events, send, pending),
    { initialProps }
  )
  return { hook, posted }
}

it.each(['pick', 'box'] as const)(
  'holds answers until the last open line has one, then posts them all as one comment (%s)',
  (last) => {
    const { hook, posted } = steps(`picks-${last}`)
    act(() => hook.result.current.steps!.pick(2, 'Yes'))
    act(() => hook.result.current.steps!.pick(0, 'Yes'))
    expect(posted).toEqual([])
    const answer = {
      pick: () => hook.result.current.steps!.pick(1, 'No'),
      box: () => void hook.result.current.fromBox('No', [], hook.result.current.waitingLine!.id)
    }[last]
    act(answer)
    expect(posted.map(({ text }) => text)).toEqual([`${HOSTS} → Yes\n${GO} → No\n${PLAN} → Yes`])
    expect(posted[0]!.intent?.answers).toEqual(['Yes', 'No', 'Yes'])
    expect(posted[0]!.skipped).toBeUndefined()
  }
)

it('posts the set once a reopened line is folded back by its own pick', () => {
  const { hook, posted } = steps('reopen-confirm-last')
  act(() => hook.result.current.steps!.pick(0, 'Yes'))
  act(() => hook.result.current.steps!.pick(1, 'No'))
  act(() => hook.result.current.steps!.reopen(0))
  act(() => hook.result.current.steps!.pick(2, 'Yes'))
  expect(posted).toEqual([])
  act(() => hook.result.current.steps!.pick(0, 'Yes'))
  expect(posted.map(({ text }) => text)).toEqual([`${HOSTS} → Yes\n${GO} → No\n${PLAN} → Yes`])
})

it('locks the lines of a send on its way, and Send then posts nothing', () => {
  const { hook, posted } = steps('pending')
  act(() => hook.result.current.steps!.pick(0, 'Yes'))
  act(() => hook.result.current.steps!.pick(1, 'No'))
  act(() => hook.result.current.steps!.pick(2, 'Yes'))
  const intent = posted[0]!.intent!
  const entry: BotItemPendingComment = {
    event: {
      id: 'pending:1',
      kind: 'commented',
      actor: { kind: 'owner' },
      data: { text: posted[0]!.text },
      at: NOW
    },
    paths: [],
    after: 0,
    eventId: null,
    requestId: null,
    questionId: null,
    plain: false,
    intent,
    failed: false
  }
  hook.rerender({ pending: [entry] })
  expect(hook.result.current.steps!.lines).toEqual([])
  expect(hook.result.current.sent.get(intent.askId)).toEqual(['Yes', 'No', 'Yes'])
  let outcome: unknown
  act(() => {
    outcome = hook.result.current.steps!.send()
  })
  expect(outcome).toBe('none')
  expect(posted).toHaveLength(1)
  // On its way, Send reads as sending; a failed send isn't.
  expect(hook.result.current.steps!.sending).toBe(true)
  hook.rerender({ pending: [{ ...entry, failed: true }] })
  expect(hook.result.current.steps!.sending).toBe(false)
})

it('says a held answer put back in the box is not saved while storage refuses it', () => {
  const answer = botItemHeldAnswer('[Image #1] first', ['/tmp/a.png'])
  expect(returnBotItemHeldAnswer(botItemCommentDraftScope(bot, 'restore-saved'), answer)).toBe(true)
  // A full localStorage: the draft lives in memory only, so its held copy must stay.
  const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
    throw new DOMException('full', 'QuotaExceededError')
  })
  try {
    expect(returnBotItemHeldAnswer(botItemCommentDraftScope(bot, 'restore-refused'), answer)).toBe(
      false
    )
  } finally {
    setItem.mockRestore()
  }
})

it('restores the exact freeform draft after a refused send with a held answer', () => {
  const uid = 'refused-ride-along'
  const { hook, posted } = steps(uid)
  const text = `${GO} → later\n> Keep this quote`
  act(() => hook.result.current.steps!.pick(0, 'Yes'))
  act(() => hook.result.current.fromBox(text, [], null))
  const [post] = posted
  expect(post?.text).toBe(`${HOSTS} → Yes\n> ${GO} → later\n> Keep this quote`)
  const scope = botItemHeldAnswersScope(bot, uid, 'e2')
  expect(botItemRefusedReplyText(post!.intent!, post!.text, readNativeChatDraftCache(scope))).toBe(
    text
  )
})

const view = (uid: string, shown: BotItem, events: readonly BotItemEvent[], hasBox: boolean) =>
  renderHook(() =>
    useBotItemQuestionSteps(bot, { ...shown, uid }, events, () => {}, [], true, hasBox)
  )
const type = (uid: string): void =>
  updateNativeChatComposerDraft(botItemCommentDraftScope(bot, uid), { text: 'w' }, 'immediate')

it('leaves a draft’s question alone when a view with no box holds an older read', () => {
  const later: BotItemEvent = { ...asking, id: 'e4' }
  const moved = { ...item, question: { eventId: later.id, text: botItemAskText(ask) } }
  const box = view('boxless-stale', moved, [asking, later], true)
  act(() => type('boxless-stale'))
  view('boxless-stale', item, [asking], false)
  expect(box.result.current.waitingLine?.eventId).toBe(later.id)
})

it('keeps words a view with no box puts in the draft on the line it then binds', () => {
  const uid = 'boxless-restore'
  const pinned = view(uid, item, [asking], false)
  // A held answer's order: its words go to the box, then the step binds its line.
  act(() => {
    type(uid)
    startBotItemReplyDraft(botItemReplyTargetDrafts, botItemCommentDraftScope(bot, uid))
    pinned.result.current.steps!.bind(1)
  })
  pinned.unmount()
  expect(view(uid, item, [asking], true).result.current.waitingLine?.id).toBe(`${asking.id}:1`)
})
