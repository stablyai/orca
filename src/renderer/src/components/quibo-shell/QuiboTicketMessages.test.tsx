// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { QuiboTicketComments } from '../../../../shared/quibo/ticket-comments'
import { QuiboTicketMessages } from './QuiboTicketMessages'

const show = (messages: QuiboTicketComments | null) => (
  <QuiboTicketMessages messages={messages} all={false}>
    <textarea aria-label="Your answer" />
  </QuiboTicketMessages>
)

afterEach(cleanup)

describe('QuiboTicketMessages', () => {
  it('keeps a half-typed answer while messages load, fail and arrive', () => {
    const { rerender } = render(show(null))
    const box = screen.getByLabelText('Your answer')
    fireEvent.change(box, { target: { value: 'Use the new key' } })
    const states: QuiboTicketComments[] = [
      { status: 'ready', comments: [{ id: '1', at: '2026-01-02T03:04:05Z', text: 'Which key?' }] },
      { status: 'unavailable' },
      { status: 'ready', comments: [] }
    ]
    for (const messages of states) {
      rerender(show(messages))
      expect(screen.getByLabelText('Your answer')).toBe(box)
    }
    expect(box).toHaveProperty('value', 'Use the new key')
  })
})
