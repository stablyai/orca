// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { parseMcpServersPaste } from '../../../../../shared/bot-tool-paste'
import { BotToolEditor } from './BotToolEditor'

afterEach(cleanup)

const onSave = vi.fn(() => Promise.resolve())
const onSaveMany = vi.fn(() => Promise.resolve())

function mount(parsePaste?: React.ComponentProps<typeof BotToolEditor>['parsePaste']) {
  onSave.mockClear()
  onSaveMany.mockClear()
  render(
    <BotToolEditor
      context={{ platform: 'darwin' }}
      host={null}
      taken={new Set()}
      onSave={onSave}
      onSaveMany={onSaveMany}
      parsePaste={parsePaste}
      onCancel={() => {}}
    />
  )
  return screen.getByLabelText('Server URL or start command')
}
const type = (box: HTMLElement, value: string): void => {
  fireEvent.input(box, { target: { value }, inputType: 'insertText' })
}
const pressEnter = (box: HTMLElement): void => {
  fireEvent.keyDown(box, { key: 'Enter' })
}

it('saves only the typed server after a paste that named several', async () => {
  const box = mount((text) => parseMcpServersPaste(text, 'darwin'))
  fireEvent.input(box, {
    target: {
      value:
        '{"mcpServers":{"one":{"url":"https://one.example.com/mcp"},"two":{"url":"https://two.example.com/mcp"}}}'
    },
    inputType: 'insertFromPaste'
  })
  expect(screen.getAllByRole('checkbox')).toHaveLength(2)

  type(box, 'https://typed.example.com/mcp')
  pressEnter(box)
  await screen.findByRole('button', { name: 'Add' })
  expect(onSaveMany).not.toHaveBeenCalled()
  expect(onSave.mock.calls).toEqual([
    [expect.objectContaining({ url: 'https://typed.example.com/mcp' })]
  ])
})

it('saves servers from typed text only after listing them', () => {
  const config = (two: string): string =>
    `{"mcpServers":{"one":{"url":"https://one.example.com/mcp"},"two":{"url":"${two}"}}}`
  const box = mount((text) => parseMcpServersPaste(text, 'darwin'))
  fireEvent.input(box, {
    target: { value: config('https://two.example.com/mcp') },
    inputType: 'insertFromPaste'
  })
  fireEvent.click(screen.getByRole('checkbox', { name: /two/ }))

  type(box, config('https://typed.example.com/mcp'))
  expect(screen.queryAllByRole('checkbox')).toHaveLength(0)
  fireEvent.click(screen.getByRole('button', { name: 'Add' }))
  expect(onSaveMany).not.toHaveBeenCalled()
  expect(screen.getAllByRole('checkbox', { checked: true })).toHaveLength(2)
  expect(screen.getByRole('button', { name: 'Add 2 servers' })).toBeTruthy()
})

it('shows the software warning before a typed command can be saved', async () => {
  const box = mount()
  type(box, 'npx -y some-mcp')
  expect(screen.queryByText(/Only add software you trust/)).toBeNull()

  pressEnter(box)
  fireEvent.keyDown(box, { key: 'Enter', repeat: true })
  expect(screen.getByText(/Only add software you trust/)).toBeTruthy()
  expect(onSave).not.toHaveBeenCalled()

  pressEnter(box)
  await screen.findByRole('button', { name: 'Add' })
  expect(onSave.mock.calls).toEqual([
    [expect.objectContaining({ command: 'npx', args: ['-y', 'some-mcp'] })]
  ])
})
