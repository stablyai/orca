// @vitest-environment happy-dom
import React, { useState } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { createEmptyRateLimitState } from '../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { StatusBarUsageArea } from './StatusBarUsageArea'
import type { StatusBarController } from './composition/use-status-bar-controller'

vi.mock('./composition/use-usage-row-widths', () => ({
  useUsageRowWidths: () => [() => {}, null]
}))
vi.mock('./usage/StatusBarUsageChangeNotices', () => ({
  StatusBarUsageChangeNotices: ({ children }: { children: React.ReactNode }) => <>{children}</>
}))

afterEach(cleanup)

const CLAUDE_READING: ProviderRateLimits = {
  provider: 'claude',
  status: 'ok',
  session: { usedPercent: 25, windowMinutes: 300, resetsAt: null, resetDescription: null },
  weekly: null,
  updatedAt: 1,
  error: null
}

it('resets usageMenuOpen when the last visible usage agent is hidden while the popover is open', () => {
  let setHasMeters!: (visible: boolean) => void
  let latestOpen = false

  function Harness(): React.JSX.Element {
    const [usageMenuOpen, setUsageMenuOpen] = useState(true)
    const [hasMeters, setMeters] = useState(true)
    setHasMeters = setMeters
    latestOpen = usageMenuOpen
    const controller = {
      anyFetching: false,
      anyVisible: hasMeters,
      canSignInFromUsageRow: () => false,
      detectedAgentIds: ['claude'],
      handleManageAccounts: () => {},
      handleOpenProviderAccounts: () => {},
      handleRefresh: () => Promise.resolve(),
      handleRefreshProvider: () => Promise.resolve(),
      handleUsageDetails: () => {},
      handleUsageMenuOpenChange: setUsageMenuOpen,
      hasVisibleUsageMeters: hasMeters,
      isEmptyUsageState: false,
      isProviderRefreshing: () => false,
      isRefreshing: false,
      ownerUsage: {
        owner: null,
        rateLimits: createEmptyRateLimitState({ claude: CLAUDE_READING }),
        accounts: null,
        remoteOwner: null,
        refreshRemote: null
      },
      recordFeatureInteraction: () => {},
      remoteOwner: null,
      rosterProviders: hasMeters ? [CLAUDE_READING] : [],
      setStatusBarUsageMode: () => {},
      showEmptyUsageCta: false,
      statusBarItems: hasMeters ? ['claude'] : [],
      statusBarUsageMode: 'compact',
      toggleStatusBarItem: () => {},
      usageMenuFocusHandoff: {
        reset: () => {},
        onPointerDownOutside: () => {},
        onCloseAutoFocus: () => {}
      },
      usageMenuOpen,
      usagePercentageDisplay: 'remaining'
    } as unknown as StatusBarController

    return (
      <TooltipProvider>
        <StatusBarUsageArea controller={controller} />
      </TooltipProvider>
    )
  }

  render(<Harness />)
  expect(latestOpen).toBe(true)

  act(() => setHasMeters(false))
  expect(latestOpen).toBe(false)

  act(() => setHasMeters(true))
  expect(latestOpen).toBe(false)
})
