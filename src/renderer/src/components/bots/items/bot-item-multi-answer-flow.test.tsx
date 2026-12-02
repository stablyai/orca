// @vitest-environment happy-dom
// The card and the comment box together, through the real steps hook, reply target, draft store and
// send path: what each click, key and box Enter leaves in the box and posts to the host.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import {
  botItemAskText,
  botItemQuestionShape,
  botItemSplitMultiAnswer,
  type BotItemAsk
} from '../../../../../shared/bots/bot-item-ask'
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
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '../../native-chat/drafts/native-chat-composer-draft-store'
import { readNativeChatDraftCache } from '../../native-chat/drafts/native-chat-draft-views'
import { imageReferencesToPromptMarkers } from '../../../../../shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { botItemCommentDraftScope, returnBotItemCommentDraft } from './bot-item-comment-draft'
import { botItemHeldAnswersScope, returnBotItemHeldAnswer } from './bot-item-held-answers'
import { BotItemQuestionLines } from './BotItemQuestionLines'
import {
  useBotItemQuestionSteps,
  type BotItemQuickReplyActions
} from './use-bot-item-question-steps'

afterEach(cleanup)

const NOW = 1_800_000_000_000
const HOSTS = 'Which hosts?'
const GO = 'Go ahead?'
const SEVERAL: BotItemAsk = {
  questions: [
    { prompt: HOSTS, multi: true, options: [{ label: 'A' }, { label: 'B' }, { label: 'C' }] },
    { prompt: GO, options: [{ label: 'Yes' }, { label: 'No' }] }
  ]
}
const ONE: BotItemAsk = {
  questions: [
    { prompt: HOSTS, multi: true, options: [{ label: 'A' }, { label: 'B' }, { label: 'C' }] }
  ]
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
const SKILL: BotItemCommentSkill = { name: 'deploy', path: '/skills/deploy/SKILL.md' }
const SHOT = '/tmp/shot.png'

type Post = {
  text: string
  paths: readonly string[]
  questionId?: string
  skills?: readonly BotItemCommentSkill[]
  skipped?: readonly number[]
  intent?: BotItemPendingIntent
}

const NO_PENDING: readonly BotItemPendingComment[] = []

function itemFor(uid: string, ask: BotItemAsk): { item: BotItem; events: BotItemEvent[] } {
  const text = botItemAskText(ask)
  const item: BotItem = {
    uid,
    number: 1,
    owner: { botId: 'agent', name: null },
    title: 'Ship it',
    description: null,
    doneMeans: null,
    status: 'needs_you',
    chat: { id: 'chat', kind: 'home', title: null },
    madeBy: null,
    question: { eventId: 'e2', text },
    closeNote: null,
    wait: null,
    links: [],
    version: 2,
    lastEventId: 'e2',
    othersLastEventId: 'e2',
    snoozedUntil: null,
    lastActivityAt: NOW,
    createdAt: NOW,
    updatedAt: NOW,
    closedAt: null
  }
  const asking: BotItemEvent = {
    id: 'e2',
    kind: 'commented',
    actor: { kind: 'bot', botId: 'agent', chatId: 'chat' },
    data: { text, ask },
    at: NOW
  }
  return { item, events: [asking] }
}

type Hook = ReturnType<typeof useBotItemQuestionSteps>

/** The item view's wiring, with the comment box as its draft store: what the real box does on Enter. */
function flow(uid: string, ask: BotItemAsk) {
  const { item, events } = itemFor(uid, ask)
  const scope = botItemCommentDraftScope(bot, uid)
  updateNativeChatComposerDraft(scope, { text: '', images: [] }, 'immediate')
  updateNativeChatComposerDraft(botItemHeldAnswersScope(bot, uid, 'e2'), { text: '' }, 'immediate')
  const posted: Post[] = []
  const box: { focused: number; glowed: number; hook: Hook | null } = {
    focused: 0,
    glowed: 0,
    hook: null
  }
  function Harness(): React.JSX.Element {
    const hook = useBotItemQuestionSteps(
      bot,
      item,
      events,
      (text, paths = [], questionId, _plain, skills, skipped, intent) =>
        posted.push({ text, paths, questionId, skills, skipped, intent }),
      NO_PENDING,
      true
    )
    box.hook = hook
    const actions: BotItemQuickReplyActions = {
      send: hook.quick,
      edit: (text) => {
        hook.answerWaiting(true)
        updateNativeChatComposerDraft(scope, { text: `${text} ` }, 'immediate')
      },
      restore: (answer, plain) => {
        ;(plain ? hook.answerNone : hook.answerWaiting)()
        hook.replyMark.show()
        return returnBotItemHeldAnswer(scope, answer)
      },
      // As the item view: a comment of its own, or an older question's words, only take focus.
      type: () => {
        if (hook.answerWaiting()) {
          hook.replyMark.show()
          box.glowed++
        } else {
          box.focused++
        }
      },
      focus: () => {
        box.focused++
      },
      checks: hook.checks,
      steps: hook.steps,
      sent: hook.sent
    }
    return (
      <div data-bot-item-pane>
        <BotItemQuestionLines
          shape={botItemQuestionShape({ text: '', ask })}
          askId="e2"
          heldScope={botItemHeldAnswersScope(bot, uid, 'e2')}
          waiting
          actions={actions}
        />
      </div>
    )
  }
  const view = render(<Harness />)
  const hook = (): Hook => box.hook!
  return {
    posted,
    box,
    hook,
    pane: () => view.container.querySelector<HTMLElement>('[data-bot-item-pane]')!,
    text: () => readNativeChatComposerDraft(scope).text,
    line: () => (hook().replyMark.hidden ? null : (hook().waitingLine?.id ?? null)),
    /** Typing in the box: words after its own. */
    type: (words: string) =>
      act(() =>
        updateNativeChatComposerDraft(
          scope,
          { text: readNativeChatComposerDraft(scope).text + words },
          'immediate'
        )
      ),
    /** The box's Enter: its words and images, naming the line its "Replying to" shows. */
    enter: (skills: readonly BotItemCommentSkill[] = []) =>
      act(() => {
        const draft = readNativeChatComposerDraft(scope)
        const line = hook().replyMark.hidden ? null : (hook().waitingLine?.id ?? null)
        const paths = draft.images.map((image) => image.path)
        // Chips become the [Image #N] of the images sent, as the box sends them.
        const text = imageReferencesToPromptMarkers(
          draft.text,
          draft.images.map((image) => image.id)
        ).trim()
        if (!hook().fromBox(text, paths, line, skills)) {
          updateNativeChatComposerDraft(scope, { text: '', images: [] }, 'immediate')
        }
      }),
    held: () => readNativeChatDraftCache(botItemHeldAnswersScope(bot, uid, 'e2'))
  }
}

const row = (label: string) =>
  screen.getByRole('button', { name: new RegExp(`^\\d+ ${label}( |$)`) })
const typeYourAnswer = () => screen.getByRole('button', { name: /Type your answer…/ })

it.each(['click', 'key'] as const)(
  'one pick-several question: checked rows stay on the card and lead the box words (%s)',
  (how) => {
    const card = flow(`one-${how}`, ONE)
    fireEvent.click(row('A'))
    fireEvent.click(row('B'))
    if (how === 'click') {
      fireEvent.click(typeYourAnswer())
    } else {
      fireEvent.keyDown(card.pane(), { key: '4' })
    }
    // Nothing is typed into the box for you; it names the question.
    expect(card.text()).toBe('')
    expect(card.line()).toBe('e2:0')
    card.type('only on weekdays')
    // Another trip to the box adds a row without touching its words.
    fireEvent.click(row('C'))
    fireEvent.click(typeYourAnswer())
    expect(card.text()).toBe('only on weekdays')
    card.enter()
    expect(card.posted).toHaveLength(1)
    expect(card.posted[0]).toMatchObject({ text: 'A, B, C, only on weekdays', questionId: 'e2' })
    expect(card.posted[0]!.intent?.answers).toEqual(['A, B, C, only on weekdays'])
    const { labels, other } = botItemSplitMultiAnswer(
      botItemQuestionShape({ text: '', ask: ONE }).decisions[0]!.replies,
      card.posted[0]!.text
    )
    expect([...labels]).toEqual(['A', 'B', 'C'])
    expect(other).toBe('only on weekdays')
  }
)

it('one pick-several question: Send with rows only posts them, with nothing left in the box', () => {
  const card = flow('one-send', ONE)
  fireEvent.click(row('B'))
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect(card.posted.map(({ text }) => text)).toEqual(['B'])
  expect(card.text()).toBe('')
})

it.each(['click', 'key'] as const)(
  'several questions: words in the box keep their line when another line asks for the box (%s)',
  (how) => {
    const card = flow(`occupied-${how}`, SEVERAL)
    // Line 1 held as rows only, then line 2 drafted in the box.
    fireEvent.click(row('A'))
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    fireEvent.click(typeYourAnswer())
    card.type('after the freeze')
    expect(card.line()).toBe('e2:1')
    // Change on line 1 reopens it; its rows show checked.
    fireEvent.click(screen.getByRole('button', { name: /Change answer/ }))
    expect(row('A').getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(row('C'))
    if (how === 'click') {
      fireEvent.click(typeYourAnswer())
    } else {
      fireEvent.keyDown(card.pane(), { key: '4' })
    }
    // The box only takes focus: same words, same line, nothing appended; line 1 keeps its rows.
    expect(card.box.focused).toBe(1)
    expect(card.text()).toBe('after the freeze')
    expect(card.line()).toBe('e2:1')
    expect(card.hook().steps!.picks[0]?.words).toBe('A')
    // Send posts what the card shows for line 1; the box's words stay for line 2.
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(card.posted.map(({ text, skipped }) => ({ text, skipped }))).toEqual([
      { text: `${HOSTS} → A, C`, skipped: [1] }
    ])
    expect(card.text()).toBe('after the freeze')
  }
)

it('several questions: a draft that names no line is taken up by Type your answer…', () => {
  const card = flow('adopt', SEVERAL)
  act(() => card.hook().answerNone())
  card.type('a thought first')
  expect(card.line()).toBe(null)
  fireEvent.click(typeYourAnswer())
  expect(card.line()).toBe('e2:0')
  expect(card.text()).toBe('a thought first')
})

it('several questions: a comment of its own in the box stays one when Type your answer… is clicked', () => {
  const card = flow('plain', SEVERAL)
  fireEvent.click(row('A'))
  card.type('just a note')
  act(() => card.hook().replyMark.hide())
  expect(card.line()).toBe(null)
  fireEvent.click(typeYourAnswer())
  expect(card.box.focused).toBe(1)
  expect(card.hook().replyMark.hidden).toBe(true)
  expect(card.text()).toBe('just a note')
  // Its Enter posts it as a comment answering no line, with no rows mixed in.
  card.enter()
  expect(card.posted.map(({ text, questionId }) => ({ text, questionId }))).toEqual([
    { text: 'just a note', questionId: undefined }
  ])
})

it('several questions: a mixed held answer survives Change, Next, a switch and Send whole', () => {
  const card = flow('mixed', SEVERAL)
  // Rows, words, an image and a skill, as line 1's answer from the box.
  fireEvent.click(row('A'))
  fireEvent.click(row('B'))
  fireEvent.click(typeYourAnswer())
  act(() => {
    returnBotItemHeldAnswer(botItemCommentDraftScope(bot, 'mixed'), {
      words: 'see [Image #1]',
      images: [SHOT],
      skills: []
    })
  })
  card.enter([SKILL])
  const mixed = { words: 'A, B, see [Image #1]', images: [SHOT], skills: [SKILL] }
  expect(card.hook().steps!.picks[0]).toEqual(mixed)
  // Line 2 drafted, so Change on line 1 reopens it in place.
  fireEvent.click(typeYourAnswer())
  card.type('later')
  fireEvent.click(screen.getByRole('button', { name: /Change answer/ }))
  // Next, unchanged: the same answer, whole.
  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  expect(card.hook().steps!.picks[0]).toEqual(mixed)
  // Reopened again with a row unchecked: still held as it was until Send.
  fireEvent.click(screen.getByRole('button', { name: /Change answer/ }))
  fireEvent.click(row('B'))
  expect(card.hook().steps!.picks[0]).toEqual(mixed)
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect(card.posted).toHaveLength(1)
  expect(card.posted[0]).toMatchObject({
    text: `${HOSTS} → A, see [Image #1]`,
    paths: [SHOT],
    skills: [SKILL],
    skipped: [1]
  })
  // Refused: the held copy is what went, so nothing is lost and nothing comes back twice.
  expect(botItemRefusedReplyText(card.posted[0]!.intent, card.posted[0]!.text, card.held())).toBe(
    ''
  )
  expect(card.hook().steps!.picks[0]).toEqual({ ...mixed, words: 'A, see [Image #1]' })
})

it('several questions: a reopened answer of own words only can go on with Next', () => {
  const card = flow('custom-only', SEVERAL)
  fireEvent.click(typeYourAnswer())
  card.type('none of these')
  card.enter()
  fireEvent.click(typeYourAnswer())
  card.type('soon')
  fireEvent.click(screen.getByRole('button', { name: /Change answer/ }))
  const next = screen.getByRole('button', { name: 'Next' })
  expect(next).toHaveProperty('disabled', false)
  fireEvent.click(next)
  expect(card.hook().steps!.picks[0]?.words).toBe('none of these')
})

it('several questions: rows unchecked on an answer of images only keep the images', () => {
  const card = flow('images-only', SEVERAL)
  fireEvent.click(row('A'))
  fireEvent.click(typeYourAnswer())
  act(() => {
    returnBotItemHeldAnswer(botItemCommentDraftScope(bot, 'images-only'), {
      words: '',
      images: [SHOT],
      skills: []
    })
  })
  card.enter()
  expect(card.hook().steps!.picks[0]).toMatchObject({ images: [SHOT] })
  fireEvent.click(typeYourAnswer())
  card.type('x')
  fireEvent.click(screen.getByRole('button', { name: /Change answer/ }))
  fireEvent.click(row('A'))
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect(card.posted[0]).toMatchObject({ paths: [SHOT], skipped: [1] })
  expect(card.posted[0]!.text.startsWith(`${HOSTS} → `)).toBe(true)
  expect(card.posted[0]!.text).not.toContain('A,')
})

it('several questions: Type your answer… puts a reopened line’s own words back in an empty box, rows staying here', () => {
  const card = flow('restore', SEVERAL)
  fireEvent.click(row('A'))
  fireEvent.click(typeYourAnswer())
  card.type('weekdays')
  card.enter()
  // Box empty: Change sends line 1's own words back to the box, its rows stay checked on the card.
  fireEvent.click(screen.getByRole('button', { name: /Change answer/ }))
  expect(card.text().trim()).toBe('weekdays')
  expect(card.line()).toBe('e2:0')
  expect(row('A').getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(row('B'))
  card.enter()
  expect(card.hook().steps!.picks[0]?.words).toBe('A, B, weekdays')
  // The last line's pick posts the set, the rows and words whole.
  fireEvent.click(row('Yes'))
  expect(card.posted.map(({ text }) => text)).toEqual([`${HOSTS} → A, B, weekdays\n${GO} → Yes`])
})

it('several questions: Next with every row unchecked keeps the own words, image and skill, and they post once', () => {
  const card = flow('zero-check-next', SEVERAL)
  fireEvent.click(row('A'))
  fireEvent.click(typeYourAnswer())
  act(() => {
    returnBotItemHeldAnswer(botItemCommentDraftScope(bot, 'zero-check-next'), {
      words: 'see [Image #1]',
      images: [SHOT],
      skills: []
    })
  })
  card.enter([SKILL])
  // Line 2 drafted, so Change on line 1 reopens it in place; its only row unchecked.
  fireEvent.click(typeYourAnswer())
  card.type('later')
  fireEvent.click(screen.getByRole('button', { name: /Change answer/ }))
  fireEvent.click(row('A'))
  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  expect(card.hook().steps!.picks[0]).toEqual({
    words: 'see [Image #1]',
    images: [SHOT],
    skills: [SKILL]
  })
  expect(card.posted).toEqual([])
  // Line 2's Enter fills the last open line: one comment, the image and skill with it.
  card.enter()
  expect(
    card.posted.map(({ text, paths, skills, questionId, skipped }) => ({
      text,
      paths,
      skills,
      questionId,
      skipped
    }))
  ).toEqual([
    {
      text: `${HOSTS} → see [Image #1]\n${GO} → later`,
      paths: [SHOT],
      skills: [SKILL],
      questionId: 'e2',
      skipped: undefined
    }
  ])
})

it('several questions: a held answer the box cannot save stays held, and the box answers its own line', () => {
  const card = flow('restore-refused', SEVERAL)
  fireEvent.click(row('A'))
  fireEvent.click(typeYourAnswer())
  card.type('weekdays')
  card.enter()
  expect(card.hook().steps!.picks[0]?.words).toBe('A, weekdays')
  // A full localStorage: the words reach the box in memory only, so the held copy must stay.
  const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
    throw new DOMException('full', 'QuotaExceededError')
  })
  try {
    fireEvent.click(screen.getByRole('button', { name: /Change answer/ }))
  } finally {
    setItem.mockRestore()
  }
  expect(card.hook().steps!.picks[0]).toEqual({ words: 'A, weekdays', images: [], skills: [] })
  // The box names line 1, not the next open line, so its Enter can't answer line 2.
  expect(card.line()).toBe('e2:0')
  fireEvent.click(row('B'))
  card.enter()
  expect(card.posted).toEqual([])
  expect(card.hook().steps!.picks[0]?.words).toBe('A, B, weekdays')
  fireEvent.click(row('Yes'))
  expect(card.posted.map(({ text, questionId }) => ({ text, questionId }))).toEqual([
    { text: `${HOSTS} → A, B, weekdays\n${GO} → Yes`, questionId: 'e2' }
  ])
})

it.each(['click', 'key'] as const)(
  'one question: a comment of its own (×) stays one when Type your answer… is used (%s)',
  (how) => {
    const card = flow(`one-plain-${how}`, ONE)
    fireEvent.click(row('A'))
    card.type('just a note')
    act(() => card.hook().replyMark.hide())
    if (how === 'click') {
      fireEvent.click(typeYourAnswer())
    } else {
      fireEvent.keyDown(card.pane(), { key: '4' })
    }
    expect(card.box.focused).toBe(1)
    expect(card.hook().replyMark.hidden).toBe(true)
    card.enter()
    // A comment answering nothing, the checked row not mixed in.
    expect(
      card.posted.map(({ text, questionId, intent }) => ({ text, questionId, intent }))
    ).toEqual([{ text: 'just a note', questionId: undefined, intent: undefined }])
  }
)

it.each([
  ['one question', ONE, 'click'],
  ['one question', ONE, 'key'],
  ['several questions', SEVERAL, 'click'],
  ['several questions', SEVERAL, 'key']
] as const)(
  '%s: a refused reply put back in the box is not taken up as an answer (%s)',
  (_, ask, how) => {
    const uid = `put-back-${ask.questions.length}-${how}`
    const card = flow(uid, ask)
    act(() => returnBotItemCommentDraft(bot, uid, 'an older answer'))
    expect(card.line()).toBeNull()
    if (how === 'click') {
      fireEvent.click(typeYourAnswer())
    } else {
      fireEvent.keyDown(card.pane(), { key: '4' })
    }
    expect(card.box.focused).toBe(1)
    expect(card.line()).toBeNull()
    expect(card.text()).toBe('an older answer')
    card.enter()
    expect(card.posted.map(({ text, questionId }) => ({ text, questionId }))).toEqual([
      { text: 'an older answer', questionId: undefined }
    ])
    // Emptied, the box answers the question again.
    fireEvent.click(typeYourAnswer())
    expect(card.line()).toBe('e2:0')
  }
)
