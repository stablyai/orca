// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { TerminalErrorToast } from './TerminalErrorToast'

afterEach(cleanup)

it('tells the user to quit and reopen Quibo when an older daemon may hold the pane', () => {
  render(
    <TooltipProvider>
      <TerminalErrorToast
        error="terminal_pane_owner_unverified_unasked_daemon"
        onDismiss={() => {}}
        onRetry={async () => false}
      />
    </TooltipProvider>
  )
  expect(screen.getByText(/older terminal service may still be running/)).toBeTruthy()
  expect(screen.getByText(/Quit and reopen Quibo/)).toBeTruthy()
  expect(screen.queryByText(/open a new terminal/)).toBeNull()
  expect(screen.queryByText(/unasked_daemon/)).toBeNull()
  expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
})

it('says it is still held, not to try again shortly, after a failed Retry', async () => {
  render(
    <TooltipProvider>
      <TerminalErrorToast
        error="terminal_pane_owner_unverified_unasked_daemon"
        onDismiss={() => {}}
        onRetry={async () => false}
      />
    </TooltipProvider>
  )
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry' })))
  expect(screen.getByText('Still held. Quit and reopen Quibo.')).toBeTruthy()
  expect(screen.queryByText(/Try again shortly/)).toBeNull()
})

it('says the session runs in another tab when Retry skipped a duplicate resume', async () => {
  render(
    <TooltipProvider>
      <TerminalErrorToast
        error="terminal_pane_owner_unverified_unasked_daemon"
        onDismiss={() => {}}
        onRetry={async () => 'running-elsewhere'}
      />
    </TooltipProvider>
  )
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Retry' })))
  expect(screen.getByText('This agent session is already running in another tab.')).toBeTruthy()
  expect(screen.queryByText(/Still held/)).toBeNull()
  expect(screen.queryByText(/Quit and reopen Quibo/)).toBeNull()
})
