// @vitest-environment happy-dom
// Each case is a state whose reading or action has no other place in the account popover.
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store/index'
import { ProviderDetailsMenu } from '../usage/ProviderDetailsMenu'

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({ recordFeatureInteraction: vi.fn(), usagePercentageDisplay: 'used' })
})
afterEach(cleanup)

it('keeps the balance of an agent without accounts, and why a reading failed', async () => {
  const entries = [{ currencyCode: 'USD', total: 12.5, toppedUp: 10, granted: 2.5 }]
  render(
    <TooltipProvider>
      <ProviderDetailsMenu
        provider={{
          provider: 'deepseek',
          session: null,
          weekly: null,
          status: 'error',
          error: 'Network error',
          updatedAt: 1,
          prepaidBalance: { available: true, entries }
        }}
        ariaLabel="Details"
      />
    </TooltipProvider>
  )
  fireEvent.pointerDown(screen.getByRole('button'), { button: 0, ctrlKey: false })
  await screen.findByRole('menu')
  expect(screen.getAllByText(/12\.50/)[0]).toBeDefined()
  expect(screen.getByText(/showing cached data/)).toBeDefined()
})
