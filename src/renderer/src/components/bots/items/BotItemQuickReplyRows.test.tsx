// @vitest-environment happy-dom
import { cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import {
  botItemQuestionShape,
  type BotItemQuickReply
} from '../../../../../shared/bots/bot-item-ask'
import { botItemHeldAnswer } from '../../../../../shared/bots/bot-item-held-answers'
import { BotItemQuestionStep } from './BotItemQuestionStep'
import { BotItemQuickReplyRows } from './BotItemQuickReplyRows'
import { useBotItemReplyMark } from './BotItemReplyingTo'
import type { BotItemQuestionSteps, BotItemQuickReplyActions } from './use-bot-item-question-steps'

afterEach(cleanup)

const REPLIES: readonly BotItemQuickReply[] = [
  { label: 'Merge it', recommended: true },
  { label: 'Wait', recommended: false }
]
const NO_REPLIES: readonly BotItemQuickReply[] = []
const OPTIONS = [{ label: 'Merge it' }, { label: 'Wait' }]

it.each([
  ['with replies', REPLIES],
  ['without replies', NO_REPLIES]
])('answers in the comment box from its last row, with no field of its own (%s)', (_, replies) => {
  const onAnswerInBox = vi.fn()
  const { container } = render(
    <div data-bot-item-pane>
      <BotItemQuickReplyRows
        question="Merge it now?"
        quickReplies={replies}
        onPick={vi.fn()}
        onAnswerInBox={onAnswerInBox}
      />
    </div>
  )
  // One text path per ask: the comment box below, never a second field in the card.
  expect(container.querySelector('input, textarea, [contenteditable]')).toBeNull()
  const row = screen.getByRole('button', { name: /Type your answer…/ })
  fireEvent.click(row)
  expect(onAnswerInBox).toHaveBeenCalledTimes(1)
  // Its key, one past the replies, does the same from the pane.
  fireEvent.keyDown(container.firstElementChild!, {
    key: String(replies.length + 1)
  })
  expect(onAnswerInBox).toHaveBeenCalledTimes(2)
})

function actions(): BotItemQuickReplyActions {
  return { send: vi.fn(), edit: vi.fn(), restore: vi.fn(() => true), type: vi.fn(), focus: vi.fn() }
}

const TWO = botItemQuestionShape({
  text: 'Plan',
  ask: {
    questions: [
      { prompt: 'Merge it now?', options: OPTIONS, recommended: 0 },
      { prompt: 'Then?', options: [{ label: 'Deploy' }] }
    ]
  }
})
const TYPED = botItemHeldAnswer('After the release')

function steps(over: Partial<BotItemQuestionSteps> = {}): BotItemQuestionSteps {
  return {
    askId: 'q1',
    shape: TWO,
    picks: [null, null],
    lines: [0, 1],
    pick: vi.fn(),
    bind: vi.fn(),
    reopened: null,
    reopen: vi.fn(),
    send: vi.fn(() => 'empty' as const),
    sending: false,
    boxEmpty: true,
    boxPlain: false,
    draftingLine: null,
    ...over
  }
}

function renderStep(shown: BotItemQuestionSteps, box: BotItemQuickReplyActions): void {
  render(<BotItemQuestionStep shape={TWO} answered={[null, null]} steps={shown} actions={box} />)
}

it('several questions: the last row binds the shown line and focuses the box', () => {
  const shown = steps()
  const box = actions()
  renderStep(shown, box)
  fireEvent.click(screen.getByRole('button', { name: /Type your answer…/ }))
  expect(shown.bind).toHaveBeenCalledWith(0)
  expect(box.type).toHaveBeenCalledTimes(1)
  // Nothing picked or typed in the card: Send stays off.
  expect(screen.getByRole('button', { name: 'Send' })).toHaveProperty('disabled', true)
})

it('several questions: Change on typed words puts them back in an empty box, not in the card', () => {
  const shown = steps({ picks: [TYPED, null] })
  const box = actions()
  renderStep(shown, box)
  fireEvent.click(screen.getByRole('button', { name: /Change answer/ }))
  expect(box.restore).toHaveBeenCalledWith(TYPED)
  expect(shown.bind).toHaveBeenCalledWith(0)
  expect(shown.reopen).not.toHaveBeenCalled()
})

it("several questions: Change on typed words never mixes them into another line's words in the box", () => {
  const shown = steps({ picks: [TYPED, null], boxEmpty: false })
  const box = actions()
  renderStep(shown, box)
  fireEvent.click(screen.getByRole('button', { name: /Change answer/ }))
  // The line reopens with its words kept; the box's words stay with their own line.
  expect(box.restore).not.toHaveBeenCalled()
  expect(shown.bind).not.toHaveBeenCalled()
  expect(shown.reopen).toHaveBeenCalledWith(0)
})

it('several questions: Type your answer… on a reopened line puts its own words back in an empty box', () => {
  const shown = steps({ picks: [TYPED, null], reopened: 0 })
  const box = actions()
  renderStep(shown, box)
  fireEvent.click(screen.getByRole('button', { name: /Type your answer…/ }))
  expect(box.restore).toHaveBeenCalledWith(TYPED)
  expect(shown.bind).toHaveBeenCalledWith(0)
  expect(box.type).not.toHaveBeenCalled()
})

it("several questions: Type your answer… on a reopened line leaves the box's words on their own line", () => {
  const shown = steps({ picks: [TYPED, null], reopened: 0, boxEmpty: false })
  const box = actions()
  renderStep(shown, box)
  fireEvent.click(screen.getByRole('button', { name: /Type your answer…/ }))
  // The line keeps its words, and the box's draft still answers the line it started on.
  expect(shown.bind).not.toHaveBeenCalled()
  expect(box.restore).not.toHaveBeenCalled()
  // Focus only: "Replying to" and the draft's target stay as they are.
  expect(box.type).not.toHaveBeenCalled()
  expect(box.focus).toHaveBeenCalledTimes(1)
})

it.each([
  [true, 'Type your answer'],
  [false, 'Reply to Reviewer…']
])("the box's placeholder for a waiting question (replies: %s)", (replies, placeholder) => {
  const question = {
    id: 'q1:0',
    eventId: 'q1',
    line: 'Merge it now?',
    replies,
    asker: 'Reviewer'
  }
  const closed = { hidden: false, hide: vi.fn(), show: vi.fn() }
  const { result } = renderHook(() =>
    useBotItemReplyMark({ current: null }, { current: null }, question, 'scope', closed)
  )
  expect(result.current.placeholder).toBe(placeholder)
})
