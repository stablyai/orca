// @vitest-environment happy-dom
import { useRef, useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { MentionTextarea } from './textarea'

afterEach(cleanup)

function Harness(): React.JSX.Element {
  const [value, setValue] = useState('')
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  return (
    <MentionTextarea
      value={value}
      onValueChange={setValue}
      textareaRef={textareaRef}
      placeholder="Add a comment…"
      rows={4}
      mentionOptions={[{ login: 'octocat', source: 'PR author' }]}
    />
  )
}

it('names the mention suggestion listbox for assistive tech', () => {
  render(<Harness />)
  const textarea = screen.getByPlaceholderText('Add a comment…')
  fireEvent.change(textarea, { target: { value: '@o' } })

  expect(screen.getByRole('listbox', { name: 'Suggestions' })).toBeTruthy()
})
