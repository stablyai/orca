// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type {
  ExtraUsageBalance,
  ProviderRateLimits
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { formatCurrencyAmount } from '../../../../../shared/agent-usage/display/currency-format'
import { StatusBarUsageArea } from '../StatusBarUsageArea'
import { ProviderSegment } from './StatusBarProviderSegment'
import { translate } from '@/i18n/i18n'
import { formatUsageChipReading } from './usage-chip-title'

const FABLE: ProviderRateLimits = {
  provider: 'claude',
  status: 'ok',
  session: null,
  weekly: null,
  fableWeekly: { usedPercent: 96, windowMinutes: 10_080, resetsAt: null, resetDescription: null },
  updatedAt: 1,
  error: null
}

afterEach(cleanup)

const chipReading = (p: ProviderRateLimits, groups = false): string =>
  formatUsageChipReading(p, 'used', translate, 'en', { groups })

it('names a compact chip by its limit', () => {
  expect(chipReading(FABLE)).toBe('Fable weekly 96% used')
})

it('names every group in full on a Detailed chip', () => {
  const bucket = (group: string, windowMinutes: number, usedPercent: number) => ({
    ...FABLE.fableWeekly!,
    name: `${group} ${windowMinutes}`,
    group,
    windowMinutes,
    usedPercent
  })
  const antigravity: ProviderRateLimits = {
    ...FABLE,
    provider: 'antigravity',
    fableWeekly: null,
    buckets: [
      bucket('Gemini Models', 300, 12),
      bucket('Gemini Models', 10_080, 24),
      bucket('Claude and GPT models', 300, 15)
    ]
  }
  expect(chipReading(antigravity, true)).toBe(
    'Gemini Models: 5h 12% · wk 24% used\nClaude and GPT models: 5h 15% used'
  )
})

it('renders provider icon before 11px alert on refresh errors', () => {
  const opencodeError: ProviderRateLimits = {
    provider: 'opencode-go',
    status: 'error',
    session: null,
    weekly: null,
    updatedAt: 1,
    error: 'HTTP 500'
  }
  const { container } = render(<ProviderSegment p={opencodeError} mode="compact" display="used" />)
  const chip = container.firstElementChild
  expect(chipReading(opencodeError)).toBe('OpenCode Go: Refresh failed')
  const svgs = [...(chip?.querySelectorAll('svg') ?? [])]
  expect(svgs).toHaveLength(2)
  // Provider icon precedes the alert icon, and the OpenCode icon uses currentColor without duplicate clip/mask IDs.
  expect(svgs[0]?.getAttribute('role')).toBeNull()
  expect(svgs[0]?.querySelector('#oc-clip')).toBeNull()
  expect(svgs[1]?.getAttribute('role')).toBe('img')
  expect(svgs[1]?.getAttribute('aria-label')).toBe('OpenCode Go: Refresh failed')
  expect(svgs[1]?.getAttribute('width')).toBe('11')
  expect(svgs[1]?.getAttribute('height')).toBe('11')
})

it('shows -- for Antigravity on switch/sign-out and keeps ··· for other providers', () => {
  const agySwitching: ProviderRateLimits = {
    provider: 'antigravity',
    status: 'fetching',
    session: null,
    weekly: null,
    updatedAt: 0,
    error: null
  }
  const agySignedOut: ProviderRateLimits = {
    provider: 'antigravity',
    status: 'unavailable',
    session: null,
    weekly: null,
    updatedAt: 1,
    error: 'Sign in with agy',
    usageMetadata: { failureKind: 'missing-credentials' }
  }
  const claudeSwitching: ProviderRateLimits = {
    provider: 'claude',
    status: 'fetching',
    session: null,
    weekly: null,
    updatedAt: 0,
    error: null
  }

  const switching = render(<ProviderSegment p={agySwitching} mode="compact" display="used" />)
  expect(switching.container.textContent).toBe('--')
  switching.unmount()

  const signedOut = render(<ProviderSegment p={agySignedOut} mode="compact" display="used" />)
  expect(signedOut.container.textContent).toBe('--')
  expect(chipReading(agySignedOut)).toBe('Antigravity: not signed in')
  signedOut.unmount()

  const claude = render(<ProviderSegment p={claudeSwitching} mode="compact" display="used" />)
  expect(claude.container.textContent).toBe('···')
})

it('renders a theme-aware SVG icon for Grok instead of an opaque favicon img', () => {
  const grok: ProviderRateLimits = {
    provider: 'grok',
    status: 'ok',
    session: { usedPercent: 16, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: 1,
    error: null
  }
  const { container } = render(<ProviderSegment p={grok} mode="compact" display="used" />)
  expect(container.querySelector('img')).toBeNull()
  expect(container.querySelector('svg')).not.toBeNull()
})

const ZEN_BALANCE: ExtraUsageBalance = {
  enabled: true,
  disabledReason: null,
  resetsAt: null,
  unit: 'currency',
  balance: 12,
  currencyCode: 'USD',
  spent: null,
  spendLimit: null,
  spentPercent: null
}

const OPENCODE_BALANCE_ONLY: ProviderRateLimits = {
  provider: 'opencode-go',
  status: 'ok',
  session: null,
  weekly: null,
  updatedAt: 1,
  error: null,
  extraUsage: ZEN_BALANCE
}

it('shows an extra-usage balance when there is no usage window to show (#62244)', () => {
  const { container } = render(
    <ProviderSegment p={OPENCODE_BALANCE_ONLY} mode="compact" display="used" />
  )
  const balance = `${formatCurrencyAmount(12, 'USD')} bal`
  expect(container.textContent).toBe(balance)
  expect(chipReading(OPENCODE_BALANCE_ONLY)).toBe(`OpenCode Go ${balance}`)
})

it('hides a disabled extra-usage balance on a balance-only chip', () => {
  const disabled: ProviderRateLimits = {
    ...OPENCODE_BALANCE_ONLY,
    extraUsage: { ...ZEN_BALANCE, enabled: false }
  }
  const { container } = render(<ProviderSegment p={disabled} mode="compact" display="used" />)
  expect(container.textContent).not.toContain('bal')
  expect(chipReading(disabled)).toBe('OpenCode Go')
})

it('names a picked machine on hover without a meter and on the unit label', () => {
  // Why: every width reads 0 here, which would collapse all chips and their unit label.
  vi.stubGlobal('ResizeObserver', undefined)
  const area = (rosterProviders: ProviderRateLimits[]) => {
    const shown = {
      hasVisibleUsageMeters: rosterProviders.length > 0,
      remoteOwner: { label: 'Studio WSL' },
      rosterProviders,
      statusBarUsageMode: 'compact',
      usageMenuOpen: false,
      usagePercentageDisplay: 'used',
      usageSurface: 'menu'
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: with the menu closed, omitted fields are only falsy flags or uncalled handlers.
    const controller = shown as React.ComponentProps<typeof StatusBarUsageArea>['controller']
    return <StatusBarUsageArea controller={controller} />
  }
  const { rerender } = render(area([]))
  expect(screen.getByTitle('Studio WSL').textContent).toBe('Usage')
  rerender(area([FABLE]))
  expect(screen.getByTitle('Studio WSL').textContent).toBe('Used')
  vi.unstubAllGlobals()
})
