// @vitest-environment happy-dom
import { useState } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { SecretValueField } from './secret-value-field'

const KEY = '-----BEGIN KEY-----\nc2VjcmV0\n-----END KEY-----\n'

it('keeps every line of a pasted key, and keeps them out of the page until shown', () => {
  let saved = ''
  function Form({ shown }: { shown: boolean }): React.JSX.Element {
    const [value, setValue] = useState('')
    saved = value
    return (
      <SecretValueField
        aria-label="Key"
        lines
        shown={shown}
        value={value}
        onValueChange={setValue}
      />
    )
  }
  const { rerender } = render(<Form shown={false} />)
  const field = (): HTMLInputElement => screen.getByRole('textbox', { name: 'Key' })

  fireEvent.paste(screen.getByLabelText('Key'), {
    clipboardData: { getData: () => KEY.replaceAll('\n', '\r\n') }
  })
  expect(saved).toBe(KEY)
  expect(field().value).not.toContain('c2VjcmV0')
  expect(document.body.innerHTML).not.toContain('c2VjcmV0')

  rerender(<Form shown />)
  expect(field().value).toBe(KEY)

  rerender(<Form shown={false} />)
  expect(document.body.innerHTML).not.toContain('c2VjcmV0')
})
