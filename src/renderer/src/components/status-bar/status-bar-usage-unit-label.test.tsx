// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { TooltipProvider } from '@/components/ui/tooltip'
import { StatusBarUsageArea } from './StatusBarUsageArea'

// Why: happy-dom measures every chip at 0px, which would fold the whole row into +N.
vi.mock('./composition/use-usage-row-widths', () => ({
  useUsageRowWidths: () => [() => {}, null]
}))

type Controller = Parameters<typeof StatusBarUsageArea>[0]['controller']

const claude: ProviderRateLimits = {
  provider: 'claude',
  session: {
    usedPercent: 63,
    windowMinutes: 300,
    resetsAt: Date.now() + 3_600_000,
    resetDescription: null
  },
  weekly: null,
  updatedAt: Date.now(),
  error: null,
  status: 'ok'
}

function controller(usageUnitLabelHidden: boolean): Controller {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the usage row reads only these members.
  return {
    anyFetching: false,
    anyVisible: true,
    canSignInFromUsageRow: false,
    handleManageAccounts: vi.fn(),
    handleOpenProviderAccounts: vi.fn(),
    handleRefresh: vi.fn(),
    handleRefreshProvider: vi.fn(),
    handleUsageDetails: vi.fn(),
    handleUsageMenuOpenChange: vi.fn(),
    hasVisibleUsageMeters: true,
    isEmptyUsageState: false,
    isProviderRefreshing: () => false,
    isRefreshing: false,
    ownerUsage: { rateLimits: {} },
    remoteOwner: null,
    rosterProviders: [claude],
    showEmptyUsageCta: false,
    statusBarUsageMode: 'verbose',
    usageMachine: null,
    usageSurface: 'menu',
    usageMenuFocusHandoff: { onPointerDownOutside: vi.fn(), onCloseAutoFocus: vi.fn() },
    usageMenuOpen: false,
    usagePercentageDisplay: 'remaining',
    usageUnitLabelHidden
  } as unknown as Controller
}

describe('status bar usage unit label', () => {
  afterEach(cleanup)

  it('drops the Remaining word from the row and its width measurement when the label is turned off', () => {
    const shown = render(
      <TooltipProvider>
        <StatusBarUsageArea controller={controller(false)} />
      </TooltipProvider>
    )
    const shownRow = shown.container.querySelector('[data-usage-row]')
    expect(shownRow?.textContent).toContain('Remaining')
    expect(shown.container.querySelector('[data-measure-unit]')).not.toBeNull()
    cleanup()

    const hidden = render(
      <TooltipProvider>
        <StatusBarUsageArea controller={controller(true)} />
      </TooltipProvider>
    )
    const hiddenRow = hidden.container.querySelector('[data-usage-row]')
    expect(hiddenRow?.textContent).not.toContain('Remaining')
    expect(hiddenRow?.textContent).toContain('37%')
    expect(hidden.container.querySelector('[data-measure-unit]')).toBeNull()
    // The visible word is gone, so the trigger's description carries the unit for screen readers.
    const trigger = hidden.container.querySelector('[data-usage-trigger]')
    const describedBy = (trigger?.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map((id) => hidden.container.ownerDocument.getElementById(id)?.textContent)
      .join(' ')
    expect(describedBy).toContain('usage remaining')
  })
})
