// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { onUsageRowKeyDown } from './usage-row-keyboard'

afterEach(cleanup)

function Row() {
  return (
    <div role="menuitem" tabIndex={0} data-testid="row" onKeyDown={onUsageRowKeyDown}>
      <button type="button" data-usage-row-refresh>
        Refresh
      </button>
      <button type="button" data-usage-row-reset>
        Reset
      </button>
    </div>
  )
}

it('moves focus to the refresh action on R and the reset action on U', () => {
  render(<Row />)
  const row = screen.getByTestId('row')
  const refresh = screen.getByRole('button', { name: 'Refresh' })
  const reset = screen.getByRole('button', { name: 'Reset' })

  row.focus()
  fireEvent.keyDown(row, { key: 'r' })
  expect(document.activeElement).toBe(refresh)

  row.focus()
  fireEvent.keyDown(row, { key: 'u' })
  expect(document.activeElement).toBe(reset)
})
