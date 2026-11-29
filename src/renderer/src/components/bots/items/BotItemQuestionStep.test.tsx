// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItemEvent } from '../../../../../shared/bots/bot-items'
import { botItemAskText, botItemQuestionShape } from '../../../../../shared/bots/bot-item-ask'
import {
  botItemHeldAnswer,
  readBotItemHeldAnswers,
  writeBotItemHeldAnswers
} from '../../../../../shared/bots/bot-item-held-answers'
import type { BotItemPendingIntent } from '../../../../../shared/bots/bot-item-pending-comments'
import {
  readNativeChatDraftCache,
  writeNativeChatDraftCache
} from '../../native-chat/drafts/native-chat-draft-views'
import { botItemClearDeliveredAnswers, botItemHeldAnswersScope } from './bot-item-held-answers'
import { BotItemQuestionStep } from './BotItemQuestionStep'
import { useBotItemQuestionSteps } from './use-bot-item-question-steps'

afterEach(cleanup)

const first = 'Which workspaces should I remove?'
const second = 'Keep the backups?'
const actions = { send: () => {}, edit: () => {}, restore: () => true, type: () => {} }

function card(uid: string, held: (string | null)[], firstMulti = true) {
  const ask = {
    questions: [
      {
        prompt: first,
        options: [{ label: 'A' }, { label: 'B' }, { label: 'C' }],
        multi: firstMulti
      },
      { prompt: second, options: [{ label: 'Yes' }, { label: 'No' }], multi: true }
    ]
  }
  const asking: BotItemEvent = {
    id: 'q1',
    kind: 'commented',
    actor: { kind: 'bot', botId: fixtureCos.id, chatId: 'chat-home' },
    data: { text: botItemAskText(ask), ask },
    at: 1
  }
  const shape = botItemQuestionShape(asking.data)

  const item = makeTestBotItem(1, {
    uid,
    status: 'needs_you',
    question: { eventId: asking.id, text: botItemAskText(ask) }
  })
  const scope = botItemHeldAnswersScope(fixtureCos, uid, asking.id)
  const setHeld = (words: (string | null)[]) =>
    writeNativeChatDraftCache(
      scope,
      writeBotItemHeldAnswers(
        shape,
        words.map((value) => (value === null ? null : botItemHeldAnswer(value)))
      )
    )
  setHeld(held)
  const posts: { text: string; skipped?: readonly number[] }[] = []
  const batches: (string | null)[][] = []
  let delivered: BotItemPendingIntent | undefined
  function Card({ reply }: { reply?: BotItemEvent }) {
    const state = useBotItemQuestionSteps(
      fixtureCos,
      item,
      reply ? [asking, reply] : [asking],
      (text, _paths, _id, _plain, _skills, skipped, intent) => {
        posts.push({ text, skipped })
        delivered = intent
      },
      []
    )
    const steps = state.steps!
    return (
      <BotItemQuestionStep
        shape={shape}
        answered={reply ? ['B', null] : []}
        steps={{
          ...steps,
          pickMany: (answers, partial) => {
            batches.push(answers.map((answer) => answer?.words ?? null))
            return steps.pickMany(answers, partial)
          }
        }}
        actions={actions}
      />
    )
  }
  const view = render(<Card />)
  return {
    container: view.container,
    posts,
    batches,
    heldWords: () =>
      readBotItemHeldAnswers(shape, readNativeChatDraftCache(scope)).map(
        (answer) => answer?.words ?? null
      ),
    deliver: () => {
      if (!delivered) {
        throw new Error('No posted answer to deliver')
      }
      const intent = delivered
      act(() => botItemClearDeliveredAnswers(scope, intent))
    },
    holdNewAnswer: () => act(() => setHeld(['B', null])),
    postNewAnswer: () =>
      view.rerender(
        <Card
          reply={{
            id: 'new',
            kind: 'commented',
            actor: { kind: 'owner' },
            at: 2,
            data: { answers: asking.id, text: `${first} → B` }
          }}
        />
      )
  }
}

function row(container: HTMLElement, label: string, on: boolean): HTMLButtonElement {
  // Each quick reply row starts with its number key; a row that is on also carries aria-pressed.
  const button = [...container.querySelectorAll('button')].find(
    (candidate) =>
      (candidate.querySelector('.truncate')?.textContent ?? '') === label &&
      (candidate.getAttribute('aria-pressed') === 'true') === on
  )
  if (!button) {
    throw new Error(`no ${on ? 'checked' : 'unchecked'} row for ${label}`)
  }
  return button
}

function sendButton(container: HTMLElement): HTMLButtonElement {
  const button = [...container.querySelectorAll('button')].find(
    (candidate) => candidate.textContent?.trim() === 'Send'
  )
  if (!button) {
    throw new Error('no Send')
  }
  return button
}

it('restores the labels of a held multi-pick into the checked rows', () => {
  const view = card('restore', ['A, C', null])
  fireEvent.click(within(view.container).getByRole('button', { name: /change/i }))
  expect(row(view.container, 'A', true)).toBeTruthy()
  expect(row(view.container, 'C', true)).toBeTruthy()
  expect(row(view.container, 'B', false)).toBeTruthy()
  expect(view.container.querySelector('input')?.value).toBe('')
})

it('posts the checked line and its Other words exactly once', () => {
  const view = card('post-once', [null, 'Yes'])
  fireEvent.click(row(view.container, 'A', false))
  fireEvent.change(view.container.querySelector('input')!, { target: { value: 'note' } })
  fireEvent.click(row(view.container, 'B', false))
  fireEvent.click(sendButton(view.container))
  expect(view.batches).toEqual([['A, B, note', null]])
  expect(view.posts.map(({ text }) => text)).toEqual([
    `${first} → A, B, note
${second} → Yes`
  ])
})

it('holds the checked line and its Other words together before changing another line', () => {
  const view = card('switch', [null, 'Yes'])
  fireEvent.click(row(view.container, 'A', false))
  fireEvent.change(view.container.querySelector('input')!, { target: { value: 'note' } })
  fireEvent.click(within(view.container).getByRole('button', { name: /change/i }))
  expect(view.posts).toEqual([])
  fireEvent.click(sendButton(view.container))
  expect(view.posts.map(({ text }) => text)).toEqual([
    `${first} → A, note
${second} → Yes`
  ])
})

it.each(['held', 'posted'])('sends the newer %s answer instead of a stale check', (source) => {
  const view = card(`stale-${source}`, [null, null])
  fireEvent.click(row(view.container, 'A', false))
  if (source === 'held') {
    view.holdNewAnswer()
  } else {
    view.postNewAnswer()
    expect(sendButton(view.container).disabled).toBe(true)
  }
  fireEvent.click(row(view.container, 'Yes', false))
  fireEvent.click(sendButton(view.container))
  expect(view.batches).toEqual([[null, 'Yes']])
  expect(view.posts.map(({ text }) => text)).toEqual([
    source === 'held'
      ? `${first} → B
${second} → Yes`
      : `${second} → Yes`
  ])
})

it('leaves a reopened line unanswered after its last check is removed', () => {
  const view = card('cleared', ['A', null])
  fireEvent.click(within(view.container).getByRole('button', { name: /change/i }))
  fireEvent.click(row(view.container, 'A', true))
  expect(sendButton(view.container).disabled).toBe(true)
  fireEvent.click(sendButton(view.container))
  expect(view.posts).toEqual([])
})

it('keeps the selected answer when an ordinary single-choice line is reopened', () => {
  const view = card('single-choice', ['A', null], false)
  fireEvent.click(within(view.container).getByRole('button', { name: /change/i }))
  expect(sendButton(view.container).disabled).toBe(false)
  fireEvent.click(sendButton(view.container))
  expect(view.posts).toEqual([{ text: `${first} → A`, skipped: [1] }])
})

it('posts only the other held answer when a reopened line was cleared', () => {
  const view = card('cleared-with-other', ['A', 'Yes'])
  fireEvent.click(within(view.container).getAllByRole('button', { name: /change/i })[0]!)
  fireEvent.click(row(view.container, 'A', true))
  fireEvent.click(sendButton(view.container))
  expect(view.posts).toEqual([{ text: `${second} → Yes`, skipped: [0] }])
  expect(view.heldWords()).toEqual([null, 'Yes'])
  view.deliver()
  expect(view.heldWords()).toEqual([null, null])
})

it('sends a checked partial answer once and skips the unanswered line', () => {
  const view = card('partial', [null, null])
  fireEvent.click(row(view.container, 'A', false))
  fireEvent.click(sendButton(view.container))
  expect(view.posts).toEqual([{ text: `${first} → A`, skipped: [1] }])
})
