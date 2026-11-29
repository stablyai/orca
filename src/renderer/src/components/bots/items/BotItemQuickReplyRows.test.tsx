// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { BotItemQuickReply } from '../../../../../shared/bots/bot-item-ask'
import { BotItemQuickReplyRows } from './BotItemQuickReplyRows'

afterEach(cleanup)

const replies: BotItemQuickReply[] = [
  { label: 'A', recommended: true },
  { label: 'B', recommended: false },
  { label: 'C', recommended: false }
]

function rowButton(container: HTMLElement, label: string): HTMLButtonElement {
  const button = [...container.querySelectorAll('button')].find(
    (candidate) =>
      candidate.textContent?.trim() === `${replies.findIndex((r) => r.label === label) + 1}${label}`
  )
  if (!button) {
    throw new Error(`no row for ${label}`)
  }
  return button
}

it('checks several rows of a pick-several question before sending them as one answer', () => {
  const onPick = vi.fn()
  const onMultiPick = vi.fn()
  const { container } = render(
    <BotItemQuickReplyRows
      question="Which workspaces should I remove?"
      quickReplies={replies}
      multi
      onPick={onPick}
      onMultiPick={onMultiPick}
      onOther={() => {}}
      onAnswerInBox={() => {}}
    />
  )
  fireEvent.click(rowButton(container, 'A'))
  fireEvent.click(rowButton(container, 'C'))
  // The first click checks a row: nothing is answered yet, so the item stays in Needs you.
  expect(onPick).not.toHaveBeenCalled()
  expect(onMultiPick).not.toHaveBeenCalled()
  expect(rowButton(container, 'A').getAttribute('aria-pressed')).toBe('true')
  expect(rowButton(container, 'B').getAttribute('aria-pressed')).toBe('false')
  expect(rowButton(container, 'C').getAttribute('aria-pressed')).toBe('true')
  // Enter in the row field sends every check, in the agent's order.
  const field = container.querySelector('input')!
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(onMultiPick).toHaveBeenCalledTimes(1)
  expect(onMultiPick).toHaveBeenCalledWith('A, C')
  expect(rowButton(container, 'A').getAttribute('aria-pressed')).toBe('false')
})

it.each(['shiftKey', 'altKey'])(
  'moves the checked answer and its Other words into the box with %s',
  (modifier) => {
    const onAnswerInBox = vi.fn()
    const onMultiPick = vi.fn()
    const { container } = render(
      <BotItemQuickReplyRows
        question="Which?"
        quickReplies={replies}
        multi
        onPick={() => {}}
        onMultiPick={onMultiPick}
        onOther={() => {}}
        onAnswerInBox={onAnswerInBox}
      />
    )
    fireEvent.click(rowButton(container, 'C'))
    fireEvent.click(rowButton(container, 'A'))
    const field = container.querySelector('input')!
    fireEvent.change(field, { target: { value: 'note' } })
    fireEvent.keyDown(field, { key: 'Enter', [modifier]: true })
    expect(onAnswerInBox.mock.calls).toEqual([['A, C, note']])
    expect(onMultiPick).not.toHaveBeenCalled()
    expect(rowButton(container, 'A').getAttribute('aria-pressed')).toBe('false')
    expect(rowButton(container, 'C').getAttribute('aria-pressed')).toBe('false')
    expect(field.value).toBe('')
  }
)

it('still answers a single-pick question on the first click', () => {
  const onPick = vi.fn()
  const { container } = render(
    <BotItemQuickReplyRows
      question="Which?"
      quickReplies={replies}
      onPick={onPick}
      onMultiPick={() => {}}
      onOther={() => {}}
      onAnswerInBox={() => {}}
    />
  )
  fireEvent.click(rowButton(container, 'B'))
  expect(onPick).toHaveBeenCalledWith(replies[1], false)
})

it('shows a reopened pick-several answer\u2019s picks as checks and replaces them, not appends', () => {
  const onMultiPick = vi.fn()
  function Held(): React.JSX.Element {
    const [checked, setChecked] = useState<ReadonlySet<string>>(new Set(['A', 'C']))
    return (
      <BotItemQuickReplyRows
        question="Which workspaces should I remove?"
        quickReplies={replies}
        multi
        checked={checked}
        onCheckedChange={setChecked}
        onPick={() => {}}
        onMultiPick={onMultiPick}
        onOther={() => {}}
        onAnswerInBox={() => {}}
      />
    )
  }
  const { container } = render(<Held />)
  expect(rowButton(container, 'A').getAttribute('aria-pressed')).toBe('true')
  expect(rowButton(container, 'C').getAttribute('aria-pressed')).toBe('true')
  // Unticking A and ticking B leaves C, so the answer replaces the held picks.
  fireEvent.click(rowButton(container, 'A'))
  fireEvent.click(rowButton(container, 'B'))
  fireEvent.keyDown(container.querySelector('input')!, { key: 'Enter' })
  expect(onMultiPick).toHaveBeenCalledWith('B, C')
})
