// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { TerminalErrorToast } from './TerminalErrorToast'

afterEach(cleanup)

function renderHold(error: string, onRetry: () => Promise<boolean>): void {
  render(
    <TooltipProvider>
      <TerminalErrorToast error={error} onDismiss={() => {}} onRetry={onRetry} />
    </TooltipProvider>
  )
}

it('keeps Retrying… until the retry settles, then says it could not reconnect', async () => {
  let settle: (reopened: boolean) => void = () => {}
  renderHold(
    'terminal_pane_owner_unverified',
    () => new Promise<boolean>((resolve) => (settle = resolve))
  )
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  const pending = screen.getByRole('button', { name: 'Retrying…' })
  expect(pending.hasAttribute('disabled')).toBe(true)
  expect(screen.queryByText(/Retry could not reconnect yet/)).toBeNull()

  await act(async () => settle(false))
  expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
  expect(screen.getByText(/Retry could not reconnect yet/)).toBeTruthy()
})

it('tells the user to quit and reopen Orca when an older daemon may hold the pane', () => {
  renderHold('terminal_pane_owner_unverified_unasked_daemon', async () => false)
  expect(screen.getByText(/older terminal service may still be running/)).toBeTruthy()
  expect(screen.getByText(/Quit and reopen Orca/)).toBeTruthy()
  expect(screen.queryByText(/open a new terminal/)).toBeNull()
  expect(screen.queryByText(/unasked_daemon/)).toBeNull()
})
