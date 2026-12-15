// @vitest-environment happy-dom
// A pane whose WSL host waits on the user's Connect (WSL hosts off) offers Connect, not an issue link.
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { TerminalErrorToast } from './TerminalErrorToast'

afterEach(cleanup)

const REFUSAL =
  'The WSL host orca-qa-p2 isn’t connected. Connect it in Settings → Remote Orca Servers.'

it('offers Connect and no issue link while the host waits on the user', async () => {
  const onConnectHost = vi.fn(async () => true)
  render(
    <TooltipProvider>
      <TerminalErrorToast
        error={REFUSAL}
        paneOnClient={false}
        onDismiss={() => {}}
        onConnectHost={onConnectHost}
      />
    </TooltipProvider>
  )
  expect(screen.queryByText('file an issue')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
  expect(onConnectHost).toHaveBeenCalledOnce()
})

it('keeps the issue link and no Connect for an ordinary error', () => {
  render(
    <TooltipProvider>
      <TerminalErrorToast error="Something broke" paneOnClient={false} onDismiss={() => {}} />
    </TooltipProvider>
  )
  expect(screen.getByText('file an issue')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull()
})
