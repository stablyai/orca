// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '../../ui/dropdown-menu'
import { TooltipProvider } from '../../ui/tooltip'
import { useAppStore } from '@/store'
import { UsageOptionsMenu } from './UsageOptionsMenu'

const originalUsageOrder = useAppStore.getState().usageOrder
const originalSetUsageOrder = useAppStore.getState().setUsageOrder
const setUsageOrder = vi.fn()

function renderOrderTrigger(): HTMLElement {
  render(
    <TooltipProvider>
      <DropdownMenu open>
        <DropdownMenuTrigger>Usage</DropdownMenuTrigger>
        <DropdownMenuContent>
          <UsageOptionsMenu />
        </DropdownMenuContent>
      </DropdownMenu>
    </TooltipProvider>
  )
  fireEvent.keyDown(screen.getByLabelText('Usage options'), { key: 'Enter' })
  const trigger = screen.getByRole('combobox', { name: 'Order' })
  trigger.focus()
  return trigger
}

beforeEach(() => {
  setUsageOrder.mockReset()
  useAppStore.setState({ usageOrder: 'least-left', setUsageOrder })
})

afterEach(() => {
  cleanup()
  useAppStore.setState({ usageOrder: originalUsageOrder, setUsageOrder: originalSetUsageOrder })
})

it('moves to the neighbouring rows on ArrowDown and ArrowUp without opening the list', async () => {
  const trigger = renderOrderTrigger()

  fireEvent.keyDown(trigger, { key: 'ArrowDown' })
  expect(screen.queryByRole('listbox')).toBeNull()
  await waitFor(() => {
    expect(document.activeElement?.textContent).toBe('Left')
  })

  trigger.focus()
  fireEvent.keyDown(trigger, { key: 'ArrowUp' })
  expect(screen.queryByRole('listbox')).toBeNull()
  await waitFor(() => {
    expect(document.activeElement?.textContent).toBe('Compact')
  })
})

it('keeps the order when a letter is typed on the Order row', () => {
  // Why one render per letter: typed letters join one search, so a later letter matches nothing.
  for (const key of ['m', 's', 'f']) {
    cleanup()
    const trigger = renderOrderTrigger()

    fireEvent.keyDown(trigger, { key })

    expect(setUsageOrder, `typed ${key}`).not.toHaveBeenCalled()
    expect(useAppStore.getState().usageOrder).toBe('least-left')
    expect(trigger.textContent).toBe('Least left first')
    expect(screen.queryByRole('listbox')).toBeNull()
  }
})

it.each(['Enter', ' '])('opens the order list with %j', (key) => {
  const trigger = renderOrderTrigger()

  fireEvent.keyDown(trigger, { key })

  expect(screen.getByRole('listbox')).toBeTruthy()
  expect(setUsageOrder).not.toHaveBeenCalled()

  // A pick from the open list still saves.
  fireEvent.click(screen.getByRole('option', { name: 'Most left first' }))
  expect(setUsageOrder).toHaveBeenCalledWith('most-left')
})
