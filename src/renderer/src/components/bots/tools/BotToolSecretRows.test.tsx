// @vitest-environment happy-dom
import { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { botToolDraftInput, draftFromServer } from '../../../../../shared/bots/tools/bot-tool-draft'
import { BotToolSecretRows } from './BotToolSecretRows'

afterEach(cleanup)

it('keeps a saved header value when its name is changed and changed back', () => {
  let payload: unknown = null
  function Harness(): React.JSX.Element {
    const [draft, setDraft] = useState(() =>
      draftFromServer({
        name: 'acme',
        url: 'https://mcp.acme.example/mcp',
        transport: 'http',
        headers: [{ key: 'Authorization', configured: true }]
      })
    )
    const input = botToolDraftInput(draft)
    payload = 'headers' in input ? input.headers : undefined
    return (
      <BotToolSecretRows
        rows={draft.headers}
        kind="header"
        onChange={(headers) => setDraft({ ...draft, headers })}
      />
    )
  }
  render(<Harness />)
  const name = screen.getByLabelText('header name 1')

  fireEvent.change(name, { target: { value: 'Authorizatio' } })
  expect(payload).toEqual([{ key: 'Authorizatio', value: '' }])

  fireEvent.change(name, { target: { value: 'Authorization' } })
  expect(payload).toEqual([{ key: 'Authorization', keep: true }])
  expect(screen.getByLabelText('header value 1').getAttribute('aria-invalid')).toBe('false')
})

it('shows the saved-values note only when a row holds a saved value', () => {
  const note = /Saved values stay private/
  const { rerender } = render(
    <BotToolSecretRows
      rows={[{ id: 'new', key: 'Authorization', value: 'Bearer x' }]}
      kind="header"
      onChange={() => {}}
    />
  )
  expect(screen.queryByText(note)).toBeNull()

  rerender(
    <BotToolSecretRows
      rows={[{ id: 'saved', key: 'Authorization', value: '', savedKey: 'Authorization' }]}
      kind="header"
      onChange={() => {}}
    />
  )
  expect(screen.queryByText(note)).not.toBeNull()
})
