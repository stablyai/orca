// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { onUsageRowKeyDown } from './usage-row-keyboard'

afterEach(cleanup)

function Menu({ refreshDisabled = false }: { refreshDisabled?: boolean }) {
  return (
    <div data-slot="dropdown-menu-content" onKeyDown={onUsageRowKeyDown}>
      <div role="menuitem" tabIndex={0} data-testid="row-1">
        <button type="button" data-usage-row-refresh disabled={refreshDisabled}>
          Refresh 1
        </button>
        <button type="button" data-usage-row-reset>
          Reset 1
        </button>
      </div>
      <div role="menuitem" tabIndex={0} data-testid="row-2">
        <button type="button" data-usage-row-refresh>
          Refresh 2
        </button>
      </div>
    </div>
  )
}

it('moves focus to the refresh action on R and the reset action on U', () => {
  render(<Menu />)
  const row = screen.getByTestId('row-1')
  const refresh = screen.getByRole('button', { name: 'Refresh 1' })
  const reset = screen.getByRole('button', { name: 'Reset 1' })

  row.focus()
  fireEvent.keyDown(row, { key: 'r' })
  expect(document.activeElement).toBe(refresh)

  row.focus()
  fireEvent.keyDown(row, { key: 'u' })
  expect(document.activeElement).toBe(reset)
})

it('keeps row navigation working while an action is focused', () => {
  render(<Menu />)
  const first = screen.getByTestId('row-1')
  const second = screen.getByTestId('row-2')
  const refresh = screen.getByRole('button', { name: 'Refresh 1' })

  first.focus()
  fireEvent.keyDown(first, { key: 'r' })
  expect(document.activeElement).toBe(refresh)

  fireEvent.keyDown(refresh, { key: 'ArrowDown' })
  expect(document.activeElement).toBe(second)

  const refresh2 = screen.getByRole('button', { name: 'Refresh 2' })
  fireEvent.keyDown(second, { key: 'r' })
  expect(document.activeElement).toBe(refresh2)
  fireEvent.keyDown(refresh2, { key: 'ArrowUp' })
  expect(document.activeElement).toBe(first)
})

it('leaves a disabled action unfocused instead of consuming its key', () => {
  render(<Menu refreshDisabled />)
  const row = screen.getByTestId('row-1')

  row.focus()
  fireEvent.keyDown(row, { key: 'r' })
  expect(document.activeElement).toBe(row)
})
