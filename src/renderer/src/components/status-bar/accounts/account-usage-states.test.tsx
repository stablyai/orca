// @vitest-environment happy-dom
// Each case is a state whose reading or action has no other place in the account popover.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store/index'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { ProviderDetailsMenu } from '../usage/ProviderDetailsMenu'
import { AccountUsageList, LiveAccountUsage } from './AccountUsageList'

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({ recordFeatureInteraction: vi.fn(), usagePercentageDisplay: 'used' })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function limit(usedPercent: number, windowMinutes: number, resetsAt: number): RateLimitWindow {
  return { usedPercent, windowMinutes, resetsAt, resetDescription: null }
}

function renderList(limits: Partial<ProviderRateLimits>): void {
  const reading: ProviderRateLimits = {
    provider: 'gemini',
    session: null,
    weekly: null,
    status: 'ok',
    error: null,
    updatedAt: 1,
    ...limits
  }
  render(
    <AccountUsageList readings={[reading]} display="used">
      <LiveAccountUsage limits={reading} />
    </AccountUsageList>
  )
}

it('drops a limit to 0% the moment it resets while its countdown follows the spent week', () => {
  vi.useFakeTimers({ now: 1_800_000_000_000 })
  const now = Date.now()
  renderList({
    session: limit(70, 300, now + 3_000),
    weekly: limit(100, 10_080, now + 86_400_000 + 3_000)
  })
  act(() => vi.advanceTimersByTime(2_999))
  expect(screen.getByRole('img', { name: /: 70% used/ })).toBeDefined()
  act(() => vi.advanceTimersByTime(1))
  expect(screen.getByRole('img', { name: /: 0% used.*resets in 1d/s })).toBeDefined()
  expect(screen.getByRole('img', { name: /100% used.*resets in 1d/ })).toBeDefined()
})

it.each([4, 40])('hides one label per line, not all of them, for %i limits', (count) => {
  const buckets = Array.from({ length: count }, (_, index) => ({
    ...limit(10, 0, 0),
    name: `Model ${10 + index}`
  }))
  renderList({ buckets })
  const hidden = [...document.querySelectorAll<HTMLElement>('[data-usage-label]')]
  expect(hidden).toHaveLength(count)
  expect(hidden.map((label) => label.dataset.widest).join('')).toHaveLength(count * 8)
})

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
