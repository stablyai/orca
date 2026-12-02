// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { DEFAULT_STATUS_BAR_USAGE_FORMAT } from '../../../../../shared/status-bar/status-bar-usage-format'
import { useAppStore } from '../../../store/index'
import * as usageSections from '../composition/status-bar-usage-sections'
import { COPILOT_UNCONFIRMED_TEXT } from '../../../../../shared/agent-usage/rate-limits/copilot-unconfirmed'
import { ProviderPanel } from './provider-usage-panel'
import { ProviderSegment } from './StatusBarProviderSegment'
import { UsageOverflowChip } from './usage-overflow-chip'

vi.mock('../composition/status-bar-usage-sections', async (importOriginal) => {
  const actual = await importOriginal<typeof usageSections>()
  return { ...actual, getStatusBarUsageSections: vi.fn(actual.getStatusBarUsageSections) }
})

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
    },
    {
      name: 'Chat',
      usedPercent: 40,
      windowMinutes: 43_200,
      resetsAt: null,
      resetDescription: null
    },
    {
      name: 'Completions',
      usedPercent: 55,
      windowMinutes: 43_200,
      resetsAt: null,
      resetDescription: null
    }
  ]
}

beforeEach(() => {
  vi.mocked(usageSections.getStatusBarUsageSections).mockClear()
  useAppStore.setState({ statusBarUsageFormat: { template: '' } })
})
afterEach(() => {
  cleanup()
  useAppStore.setState({ statusBarUsageFormat: { ...DEFAULT_STATUS_BAR_USAGE_FORMAT } })
})

function chipTitle(container: HTMLElement): string | null {
  return container.firstElementChild?.getAttribute('title') ?? null
}

it('titles a compact chip from the sections it already derived', () => {
  const { container } = render(
    <ProviderSegment p={FABLE} mode="compact" display="used" hostLabel="build-box" />
  )
  expect(chipTitle(container)).toBe('Claude Fable 96% used\nbuild-box')
  expect(usageSections.getStatusBarUsageSections).toHaveBeenCalledTimes(1)
})

it('builds no tooltip for an off-layout measuring chip', () => {
  const { container } = render(
    <ProviderSegment p={FABLE} mode="compact" display="used" measuring countdownActive={false} />
  )
  expect(chipTitle(container)).toBeNull()
  expect(usageSections.getStatusBarUsageSections).toHaveBeenCalledTimes(1)
})

it('keeps naming hidden providers in the overflow chip tooltip', () => {
  const { container } = render(
    <UsageOverflowChip hidden={[FABLE]} providerCount={2} display="used" />
  )
  expect(chipTitle(container)).toBe('Also: Claude Fable 96% used')
})

it('shows the unconfirmed sentence instead of an AIC percentage', () => {
  useAppStore.setState({ statusBarUsageFormat: { template: '{buckets}' } })
  const { container } = render(<ProviderSegment p={COPILOT} display="used" />)
  const text = container.textContent ?? ''
  expect(text).toContain(COPILOT_UNCONFIRMED_TEXT)
  expect(text).toContain('--')
  expect(text).not.toContain('88%')
  expect(text).not.toContain('AIC')
  expect(text).not.toContain('Chat')
  expect(text).not.toContain('Completions')
  expect(text).not.toContain('%')
})

it('shows -- beside the unconfirmed sentence when Copilot has no AIC bucket', () => {
  const chatOnly: ProviderRateLimits = {
    ...COPILOT,
    buckets: (COPILOT.buckets ?? []).filter((bucket) => bucket.name !== 'AIC')
  }
  const { container } = render(<ProviderSegment p={chatOnly} display="used" />)
  const text = container.textContent ?? ''
  expect(text).toContain(COPILOT_UNCONFIRMED_TEXT)
  expect(text).toContain('--')
  expect(text).not.toContain('%')
  expect(text).not.toContain('Chat')
})

it('shows unconfirmed instead of a warning when a failed Copilot refresh still has Chat', () => {
  const failed: ProviderRateLimits = {
    ...COPILOT,
    status: 'error',
    error: 'Copilot usage request failed',
    buckets: (COPILOT.buckets ?? []).filter((bucket) => bucket.name !== 'AIC'),
    usageMetadata: { source: 'cli', attemptedSources: ['cli'], failureKind: 'server' }
  }
  const { container } = render(<ProviderSegment p={failed} compact mode="compact" display="used" />)
  const text = container.textContent ?? ''
  expect(text).toContain(COPILOT_UNCONFIRMED_TEXT)
  expect(container.querySelector('.lucide-triangle-alert')).toBeNull()
  expect(text).not.toContain('--')
  expect(text).not.toContain('AIC')
  expect(text).not.toContain('%')
})

it('shows the same unconfirmed sentence in the details panel', () => {
  const { container } = render(<ProviderPanel p={COPILOT} />)
  const text = container.textContent ?? ''
  expect(text).toContain(COPILOT_UNCONFIRMED_TEXT)
  expect(text).not.toContain('88%')
  expect(text).not.toContain('AIC')
})

it('names a hidden Copilot chip as remaining while other hidden chips follow the global display', () => {
  const { container } = render(
    <UsageOverflowChip hidden={[FABLE, COPILOT]} providerCount={3} display="used" />
  )
  expect(chipTitle(container)).toBe(`Also: Claude Fable 96% used, ${COPILOT_UNCONFIRMED_TEXT}`)
})
