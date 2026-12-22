// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as ProviderSegmentModule from './usage/StatusBarProviderSegment'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { StatusBarUsageArea } from './StatusBarUsageArea'
import type { useStatusBarController } from './composition/use-status-bar-controller'

type StatusBarController = NonNullable<ReturnType<typeof useStatusBarController>>

vi.mock('./usage/StatusBarProviderSegment', async (importOriginal) => ({
  ...(await importOriginal<typeof ProviderSegmentModule>()),
  ClippedRowProviderSegment: ({ p }: { p: ProviderRateLimits }) => (
    <span data-order-chip={p.provider} />
  )
}))
// Why: happy-dom measures every width as 0, which would fold every chip into the overflow chip.
vi.mock('./composition/use-usage-row-widths', () => ({
  useUsageRowWidths: () => [() => {}, null]
}))

function reading(
  provider: ProviderRateLimits['provider'],
  usedPercent: number
): ProviderRateLimits {
  return {
    provider,
    status: 'ok',
    session: { usedPercent, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: 1,
    error: null
  }
}

// Gemini has used the most and Codex the least; Fixed keeps this given order.
const providers = [reading('claude', 50), reading('codex', 10), reading('gemini', 80)]

function controller(): StatusBarController {
  // Why only these fields: they are all the usage area reads from the controller.
  const fake = {
    anyFetching: false,
    anyVisible: false,
    handleRefresh: () => {},
    handleUsageMenuOpenChange: () => {},
    hasVisibleUsageMeters: false,
    isEmptyUsageState: false,
    isRefreshing: false,
    remoteOwner: null,
    rosterProviders: providers,
    showEmptyUsageCta: false,
    statusBarUsageMode: 'verbose',
    usageSurface: 'menu',
    usageMenuFocusHandoff: { onPointerDownOutside: () => {}, onCloseAutoFocus: () => {} },
    usageMenuOpen: false,
    usagePercentageDisplay: 'used'
  }
  return fake as unknown as StatusBarController
}

const chipOrder = () =>
  Array.from(document.querySelectorAll<HTMLElement>('[data-usage-trigger] [data-order-chip]')).map(
    (chip) => chip.dataset.orderChip
  )

const originalUsageOrder = useAppStore.getState().usageOrder

beforeEach(() => {
  useAppStore.setState({ usageOrder: 'least-left' })
})

afterEach(() => {
  cleanup()
  useAppStore.setState({ usageOrder: originalUsageOrder })
})

it('shows the bar chips in the chosen usage order and re-sorts when it changes', () => {
  render(
    <TooltipProvider>
      <StatusBarUsageArea controller={controller()} />
    </TooltipProvider>
  )
  expect(chipOrder()).toEqual(['gemini', 'claude', 'codex'])

  act(() => useAppStore.setState({ usageOrder: 'most-left' }))
  expect(chipOrder()).toEqual(['codex', 'claude', 'gemini'])

  act(() => useAppStore.setState({ usageOrder: 'fixed' }))
  expect(chipOrder()).toEqual(['claude', 'codex', 'gemini'])
})
