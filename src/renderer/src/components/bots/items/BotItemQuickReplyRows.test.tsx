// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react'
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
    (candidate) => candidate.textContent?.trim() === `${replies.findIndex((r) => r.label === label) + 1}${label}`
  )
  if (!button) {
    throw new Error(`no row for ${label}`)
  }
  return button as HTMLButtonElement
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
