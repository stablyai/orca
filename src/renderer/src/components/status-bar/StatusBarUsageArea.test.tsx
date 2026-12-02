// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { DEFAULT_STATUS_BAR_USAGE_FORMAT } from '../../../../shared/status-bar/status-bar-usage-format'
import type { UsageRowWidths } from './composition/status-bar-usage-collapse'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '../../store/index'
import { COPILOT_UNCONFIRMED_TEXT } from '../../../../shared/agent-usage/rate-limits/copilot-unconfirmed'
import { StatusBarUsageArea } from './StatusBarUsageArea'
import { previewUsageController } from './status-bar-usage-area-preview'

const widths = vi.hoisted(() => {
  const current: UsageRowWidths = {
    available: 10_000,
    chipGap: 0,
    unitLabelWidth: 50,
    moreChipWidth: 24,
    chips: {
      copilot: [100, 100, 100],
      claude: [100, 100, 100]
    }
  }
  return { current }
})

vi.mock('./composition/use-usage-row-widths', () => ({
  useUsageRowWidths: () => [() => {}, widths.current]
}))

const FABLE: ProviderRateLimits = {
  provider: 'claude',
  status: 'ok',
  session: null,
  weekly: null,
  fableWeekly: { usedPercent: 96, windowMinutes: 10_080, resetsAt: null, resetDescription: null },
  updatedAt: 1,
  error: null
}

const COPILOT: ProviderRateLimits = {
  provider: 'copilot',
  status: 'ok',
  session: null,
  weekly: null,
  updatedAt: 1,
  error: null,
  buckets: [
    {
      name: 'AIC',
      usedPercent: 12,
      windowMinutes: 43_200,
      resetsAt: null,
      resetDescription: null
    }
  ]
}

afterEach(() => {
  cleanup()
  widths.current = {
    available: 10_000,
    chipGap: 0,
    unitLabelWidth: 50,
    moreChipWidth: 24,
    chips: {
      copilot: [100, 100, 100],
      claude: [100, 100, 100]
    }
  }
  useAppStore.setState({ statusBarUsageFormat: { ...DEFAULT_STATUS_BAR_USAGE_FORMAT } })
})

function triggerText(container: HTMLElement): string {
  return container.querySelector('[data-usage-trigger]')?.textContent ?? ''
}

function renderArea(node: ReactNode): ReturnType<typeof render> {
  return render(<TooltipProvider>{node}</TooltipProvider>)
}

it('omits the shared Used label and its measured width when only Copilot is shown', () => {
  useAppStore.setState({ statusBarUsageFormat: { template: '' } })
  // The chip fits, but not the chip plus a 50px Used label. Copilot must not reserve that label.
  widths.current = { ...widths.current, available: 120 }
  const { container } = renderArea(
    <StatusBarUsageArea controller={previewUsageController([COPILOT], 'used')} />
  )
  const text = triggerText(container)
  expect(text).toContain(COPILOT_UNCONFIRMED_TEXT)
  expect(text).not.toContain('88%')
  expect(text).not.toContain('Used')
  expect(container.querySelector('[data-measure-unit]')).toBeNull()
})

it('keeps the shared Used label when another provider shares the row', () => {
  useAppStore.setState({ statusBarUsageFormat: { template: '' } })
  const { container } = renderArea(
    <StatusBarUsageArea controller={previewUsageController([FABLE, COPILOT], 'used')} />
  )
  const text = triggerText(container)
  expect(text).toContain('Used')
  expect(text).toContain(COPILOT_UNCONFIRMED_TEXT)
  expect(text).not.toContain('88%')
  expect(container.querySelector('[data-measure-unit]')).not.toBeNull()
})

it('keeps an ordinary chip remaining number next to the shared Remaining label', () => {
  useAppStore.setState({ statusBarUsageFormat: { template: '' } })
  const { container } = renderArea(
    <StatusBarUsageArea controller={previewUsageController([FABLE], 'remaining')} />
  )
  const text = triggerText(container)
  expect(text).toContain('Remaining')
  expect(text).toContain('4%')
  expect(text).not.toContain('% left')
})
