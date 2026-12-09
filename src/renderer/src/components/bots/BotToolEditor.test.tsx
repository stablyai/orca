// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { BotToolEditor } from './BotToolEditor'

afterEach(() => {
  cleanup()
  onSave.mockClear()
})

const onSave = vi.fn(() => Promise.resolve())
const mount = (taken = new Set<string>()) =>
  render(
    <BotToolEditor
      context={{ platform: 'darwin' }}
      host={null}
      taken={taken}
      onSave={onSave}
      onCancel={() => {}}
    />
  )

it('reads typed text only when the box is left, and a details edit keeps the box', () => {
  mount()
  const source = screen.getByLabelText('Server URL or start command')
  fireEvent.change(source, { target: { value: 'ht' } })
  expect(screen.queryByText(/Only add software you trust/)).toBeNull()

  fireEvent.change(source, { target: { value: 'https://mcp.example.com/mcp' } })
  fireEvent.blur(source)
  fireEvent.click(screen.getByText('Edit details'))
  expect(screen.getByLabelText('Server URL')).toHaveProperty('value', 'https://mcp.example.com/mcp')

  fireEvent.change(screen.getByLabelText('Server name'), { target: { value: 'docs' } })
  expect(source).toHaveProperty('value', 'https://mcp.example.com/mcp')

  fireEvent.change(screen.getByLabelText('Server URL'), {
    target: { value: 'https://b.example.com' }
  })
  expect(source).toHaveProperty('value', '')
})

it('adds a typed address that was not read yet in one submit', () => {
  const { container } = mount()
  fireEvent.change(screen.getByLabelText('Server URL or start command'), {
    target: { value: 'https://mcp.example.com/mcp' }
  })
  fireEvent.submit(container.querySelector('form')!)
  expect(onSave).toHaveBeenCalledTimes(1)
})

it('adds a different typed address after a pasted name clashed', () => {
  const { container } = mount(new Set(['notion']))
  const source = screen.getByLabelText('Server URL or start command')
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
    source,
    'https://mcp.notion.com/mcp'
  )
  source.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste' }))
  expect(screen.getByRole('alert').textContent).toContain('notion')
  fireEvent.change(source, { target: { value: 'https://mcp.linear.app/mcp' } })
  fireEvent.submit(container.querySelector('form')!)
  expect(onSave).toHaveBeenCalledTimes(1)
})
