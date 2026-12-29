// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentEnvironmentRows } from './AgentEnvironmentRows'

afterEach(cleanup)

const NEWLINE_VALUE = 'first\nsecond'
const STRIPPED_VALUE = 'firstsecond'

function rowOf(element: HTMLElement): HTMLElement {
  const row = element.closest('.grid')
  if (!(row instanceof HTMLElement)) {
    throw new Error('expected the environment row')
  }
  return row
}

function blurRow(element: HTMLElement): void {
  fireEvent.focusOut(rowOf(element), { relatedTarget: document.body })
}

it.each([STRIPPED_VALUE, ''])(
  'preserves a saved newline value until explicitly replaced with %j',
  (replacement) => {
    const save = vi.fn()
    render(
      <AgentEnvironmentRows
        names={['TOKEN']}
        values={{ TOKEN: NEWLINE_VALUE }}
        save={save}
        remove={vi.fn()}
      />
    )
    const value = screen.getByLabelText('Value for TOKEN') as HTMLInputElement
    expect(value.value).toBe('')
    expect(value.placeholder).toBe('Saved value · enter to replace')

    blurRow(value)
    expect(save).not.toHaveBeenCalled()

    fireEvent.change(value, { target: { value: STRIPPED_VALUE } })
    if (replacement === '') {
      fireEvent.change(value, { target: { value: '' } })
    }
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(save).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledWith('TOKEN', 'TOKEN', replacement)
  }
)

it('saves an explicit replacement of a stored newline value', () => {
  const save = vi.fn()
  render(
    <AgentEnvironmentRows
      names={['TOKEN']}
      values={{ TOKEN: NEWLINE_VALUE }}
      save={save}
      remove={vi.fn()}
    />
  )
  const value = screen.getByLabelText('Value for TOKEN')
  fireEvent.change(value, { target: { value: 'replaced' } })
  blurRow(value)
  expect(save).toHaveBeenCalledTimes(1)
  expect(save).toHaveBeenCalledWith('TOKEN', 'TOKEN', 'replaced')
})

it('keeps the stored newline value when only the name changes', () => {
  const save = vi.fn()
  render(
    <AgentEnvironmentRows
      names={['TOKEN']}
      values={{ TOKEN: NEWLINE_VALUE }}
      save={save}
      remove={vi.fn()}
    />
  )
  const name = screen.getByLabelText('Environment variable name')
  fireEvent.change(name, { target: { value: 'TOKEN2' } })
  blurRow(name)
  expect(save).toHaveBeenCalledTimes(1)
  expect(save).toHaveBeenCalledWith('TOKEN', 'TOKEN2', NEWLINE_VALUE)
})

it('commits a valid remote row on blur when values are not provided', () => {
  const save = vi.fn()
  render(<AgentEnvironmentRows names={['TOKEN']} save={save} remove={vi.fn()} />)
  const value = screen.getByLabelText('Value for TOKEN')
  fireEvent.change(value, { target: { value: 'next-secret' } })
  blurRow(value)
  expect(save).toHaveBeenCalledTimes(1)
  expect(save).toHaveBeenCalledWith('TOKEN', 'TOKEN', 'next-secret')
})

it('does not commit an invalid remote draft on blur', () => {
  const save = vi.fn()
  render(<AgentEnvironmentRows names={['TOKEN']} save={save} remove={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: 'Add variable' }))
  const name = screen.getAllByLabelText('Environment variable name')[1]
  fireEvent.change(name, { target: { value: '1bad' } })
  blurRow(name)
  expect(save).not.toHaveBeenCalled()
})
