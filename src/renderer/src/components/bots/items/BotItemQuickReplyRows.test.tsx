// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { BotItemQuickReplyRows } from './BotItemQuickReplyRows'

afterEach(cleanup)

function Controlled({ onOther }: { onOther: (words: string) => void }): React.JSX.Element {
  const [other, setOther] = useState('a long answer')
  return (
    <BotItemQuickReplyRows
      question="Merge it now?"
      quickReplies={[{ label: 'Merge it', recommended: false }]}
      onPick={() => {}}
      onOther={onOther}
      onAnswerInBox={() => {}}
      other={other}
      onOtherChange={setOther}
    />
  )
}

it('leaves a controlled Other… field to its owner, so a refused answer keeps its words', () => {
  const onOther = vi.fn()
  render(<Controlled onOther={onOther} />, { wrapper: TooltipProvider })
  const field = screen.getByRole<HTMLInputElement>('textbox')
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(onOther).toHaveBeenCalledWith('a long answer')
  expect(field.value).toBe('a long answer')
})

it('clears its own Other… field once the answer goes', () => {
  const onOther = vi.fn()
  render(
    <BotItemQuickReplyRows
      question="Merge it now?"
      quickReplies={[{ label: 'Merge it', recommended: false }]}
      onPick={() => {}}
      onOther={onOther}
      onAnswerInBox={() => {}}
    />,
    { wrapper: TooltipProvider }
  )
  const field = screen.getByRole<HTMLInputElement>('textbox')
  fireEvent.change(field, { target: { value: 'my words' } })
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(onOther).toHaveBeenCalledWith('my words')
  expect(field.value).toBe('')
})

it('wraps long option labels instead of truncating on both Items page and popover surfaces', () => {
  const longLabel =
    'Start with US-East only and add EU when the first enterprise install requests an allowlist'
  for (const surface of ['item', 'popover'] as const) {
    const view = render(
      <BotItemQuickReplyRows
        question="Provision static egress IPs?"
        quickReplies={[{ label: longLabel, recommended: true }]}
        onPick={() => {}}
        onOther={() => {}}
        onAnswerInBox={() => {}}
        surface={surface}
      />,
      { wrapper: TooltipProvider }
    )
    const optionText = view.getByText(longLabel)
    expect(optionText.className).toContain('whitespace-normal')
    expect(optionText.className).not.toContain('truncate')
    view.unmount()
  }
})
