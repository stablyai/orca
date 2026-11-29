// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it } from 'vitest'
import { botItemQuestionShape } from '../../../../../shared/bots/bot-item-ask'
import {
  botItemHeldAnswer,
  botItemHeldAnswerIsReply,
  type BotItemHeldAnswer
} from '../../../../../shared/bots/bot-item-held-answers'
import { BotItemQuestionStep } from './BotItemQuestionStep'
import type { BotItemQuestionSteps, BotItemQuickReplyActions } from './use-bot-item-question-steps'

afterEach(cleanup)

const several = botItemQuestionShape({
  text: 'Pick workspaces',
  ask: {
    questions: [
      { prompt: 'Which workspaces should I remove?', options: [{ label: 'A' }, { label: 'B' }, { label: 'C' }], multi: true },
      { prompt: 'Keep the backups?', options: [{ label: 'Yes' }, { label: 'No' }], multi: true }
    ]
  }
})

/** The card over the real step component, with picks kept here and the write counted. */
function card(
  shape: typeof several,
  picked: readonly (string | null)[]
): {
  container: HTMLElement
  picks: () => readonly (BotItemHeldAnswer | null)[]
  reopened: () => number | null
} {
  const written: { current: readonly (BotItemHeldAnswer | null)[] } = {
    current: picked.map((pick) => (pick === null ? null : botItemHeldAnswer(pick)))
  }
  const reopenedAt: { current: number | null } = { current: null }
  function Card(): React.JSX.Element {
    const [, redraw] = useState(0)
    const [, force] = useState(0)
    const lines = shape.decisions.map((_, index) => index)
    const steps: BotItemQuestionSteps = {
      askId: 'q1',
      shape,
      picks: written.current,
      lines,
      pick: (index, words) => {
        if (!botItemHeldAnswerIsReply(written.current[index], words)) {
          written.current = written.current.map((held, at) =>
            at === index ? botItemHeldAnswer(words) : held
          )
        }
        force((n) => n + 1)
      },
      pickMany: (answers) => {
        written.current = written.current.map((held, at) => answers[at] ?? held)
        force((n) => n + 1)
        return 'held'
      },
      bind: () => {},
      get reopened() {
        return reopenedAt.current
      },
      reopen: (index) => {
        reopenedAt.current = index
        redraw((n) => n + 1)
      },
      send: () => 'empty',
      sending: false
    }
    const actions: BotItemQuickReplyActions = {
      send: () => {},
      edit: () => {},
      restore: () => true,
      type: () => {}
    }
    return <BotItemQuestionStep shape={shape} answered={[]} steps={steps} actions={actions} />
  }
  const { container } = render(<Card />)
  return {
    container,
    picks: () => written.current,
    reopened: () => reopenedAt.current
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
  return button as HTMLButtonElement
}

function sendButton(container: HTMLElement): HTMLButtonElement {
  const button = [...container.querySelectorAll('button')].find(
    (candidate) => candidate.textContent?.trim() === 'Send'
  )
  if (!button) {
    throw new Error('no Send')
  }
  return button as HTMLButtonElement
}

it("reopens a held pick-several answer with its labels checked, not in Other…", () => {
  const view = card(several, ['A, C', null])

  const change = [...view.container.querySelectorAll('button')].find((candidate) =>
    candidate.textContent?.includes('Change')
  )
  if (!change) {
    throw new Error('no Change')
  }
  fireEvent.click(change)

  expect(row(view.container, 'A', true)).toBeTruthy()
  expect(row(view.container, 'C', true)).toBeTruthy()
  expect(row(view.container, 'B', false)).toBeTruthy()
  const other = view.container.querySelector<HTMLInputElement>('input')
  expect(other?.value ?? '').toBe('')
})

it('posts a checked line with its Other… words once, and clears the check', () => {
  const view = card(several, [null, 'Yes'])
  fireEvent.click(row(view.container, 'A', false))
  const other = view.container.querySelector<HTMLInputElement>('input')
  fireEvent.change(other!, { target: { value: 'note' } })
  fireEvent.click(row(view.container, 'B', false))
  fireEvent.click(sendButton(view.container))

  expect(view.picks()[0]?.words).toBe('A, B, note')
  expect(view.picks()[1]?.words).toBe('Yes')
})

it('does not let a stale check replace a newer answer on the same line', () => {
  const view = card(several, ['B', 'Yes'])
  // A check left on a line a comment already answered is not sent again.
  fireEvent.click(sendButton(view.container))
  expect(view.picks()[0]?.words).toBe('B')
})

it('keeps Send for a set of checks that still waits on another line', () => {
  const view = card(several, [null, null])
  fireEvent.click(row(view.container, 'A', false))
  fireEvent.click(sendButton(view.container))
  expect(view.picks()[0]?.words).toBe('A')
})
