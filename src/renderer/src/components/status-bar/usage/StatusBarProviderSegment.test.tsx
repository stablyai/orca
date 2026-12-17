// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type {
  ExtraUsageBalance,
  ProviderRateLimits
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { formatCurrencyAmount } from '../../../../../shared/agent-usage/display/currency-format'
import * as usageSections from '../composition/status-bar-usage-sections'
import { ProviderSegment } from './StatusBarProviderSegment'
import { UsageOverflowChip } from './usage-overflow-chip'
import { UsageBar } from './usage-meter'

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

beforeEach(() => vi.mocked(usageSections.getStatusBarUsageSections).mockClear())
afterEach(cleanup)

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

it('renders provider icon before 11px alert with hover title on refresh errors', () => {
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
  expect(chip?.getAttribute('title')).toBe('OpenCode Go: Refresh failed')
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
  expect(chipTitle(signedOut.container)).toBe('Antigravity: not signed in')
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

it('keeps a regular window countdown out of the compact title', () => {
  const { container } = render(
    <ProviderSegment
      p={{
        ...FABLE,
        fableWeekly: null,
        weekly: {
          usedPercent: 96,
          windowMinutes: 10_080,
          resetsAt: Date.UTC(2026, 0, 4, 19),
          resetDescription: null
        }
      }}
      mode="compact"
      display="used"
    />
  )
  expect(chipTitle(container)).toBe('Claude 96% used')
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
  expect(chipTitle(container)).toBe(`OpenCode Go ${balance}`)
})

it('hides a disabled extra-usage balance on a balance-only chip', () => {
  const disabled: ProviderRateLimits = {
    ...OPENCODE_BALANCE_ONLY,
    extraUsage: { ...ZEN_BALANCE, enabled: false }
  }
  const { container } = render(<ProviderSegment p={disabled} mode="compact" display="used" />)
  expect(container.textContent).not.toContain('bal')
  expect(chipTitle(container)).toBeNull()
})

it('groups Claude weekly, 5h session, and Fable windows in compact mode with per-window pace colors', () => {
  const now = Date.UTC(2026, 11, 16, 12, 0, 0)
  const claude: ProviderRateLimits = {
    provider: 'claude',
    status: 'ok',
    weekly: {
      usedPercent: 17,
      windowMinutes: 10_080,
      resetsAt: now + 4 * 86_400_000,
      resetDescription: null
    },
    session: {
      usedPercent: 0,
      windowMinutes: 300,
      resetsAt: now + 4 * 3_600_000,
      resetDescription: null
    },
    fableWeekly: {
      usedPercent: 9,
      windowMinutes: 10_080,
      resetsAt: now + 4 * 86_400_000,
      resetDescription: null
    },
    updatedAt: now,
    error: null
  }
  const { container } = render(
    <ProviderSegment p={claude} mode="compact" barMode="compact" display="remaining" />
  )
  const group = container.querySelector('[data-usage-claude-group]')
  expect(group).not.toBeNull()
  expect(group?.textContent).toBe('83%·5h 100%·F 91%')
  const coloredValues = [...(group?.querySelectorAll('.usage-pace-text') ?? [])]
  expect(coloredValues).toHaveLength(3)
  for (const el of coloredValues) {
    expect(el).toBeInstanceOf(HTMLElement)
    if (el instanceof HTMLElement) {
      expect(el.style.getPropertyValue('--usage-pace-dark')).toMatch(/^hsl\(/)
      expect(el.style.getPropertyValue('--usage-pace-light')).toMatch(/^hsl\(/)
    }
  }
})

it('renders UsageBar with continuous pace fill and white reset marker in remaining and used modes', () => {
  const now = Date.UTC(2026, 11, 16, 12, 0, 0)
  const window = {
    usedPercent: 40,
    windowMinutes: 300,
    resetsAt: now + 1.5 * 3_600_000,
    resetDescription: null
  }
  const remainingView = render(
    <UsageBar usedPercent={40} display="remaining" tone="pace" window={window} now={now} />
  )
  const remainingMarker = remainingView.container.querySelector('[data-usage-reset-marker]')
  expect(remainingMarker).toBeInstanceOf(HTMLElement)
  if (remainingMarker instanceof HTMLElement) {
    expect(remainingMarker.style.left).toContain('30%')
  }
  remainingView.unmount()

  const usedView = render(
    <UsageBar usedPercent={40} display="used" tone="pace" window={window} now={now} />
  )
  const usedMarker = usedView.container.querySelector('[data-usage-reset-marker]')
  expect(usedMarker).toBeInstanceOf(HTMLElement)
  if (usedMarker instanceof HTMLElement) {
    expect(usedMarker.style.left).toContain('70%')
  }
})

function expectHtmlElement(el: Element | null): HTMLElement {
  expect(el).toBeInstanceOf(HTMLElement)
  if (!(el instanceof HTMLElement)) {
    throw new Error('Expected HTMLElement')
  }
  return el
}

it('renders live Mission Control remaining percentages, left-aligned fills, right-to-left markers, and orange/green pace colors', () => {
  const now = Date.UTC(2026, 11, 17, 11, 30, 0)
  const HOUR_MS = 3_600_000

  // Codex 7d: 51% used -> 49% remaining, 48h left (28.6%) -> bar 49%, marker 28.6% (left of fill end), green
  const codexWindow = {
    usedPercent: 51,
    windowMinutes: 10_080,
    resetsAt: now + 48 * HOUR_MS,
    resetDescription: null
  }
  const codexBar = render(
    <UsageBar usedPercent={51} display="remaining" tone="pace" window={codexWindow} now={now} />
  )
  const codexFill = expectHtmlElement(
    codexBar.container.querySelector('[data-usage-bar] > span > span')
  )
  const codexMarker = expectHtmlElement(
    codexBar.container.querySelector('[data-usage-reset-marker]')
  )
  expect(codexFill.style.width).toBe('49%')
  expect(codexMarker.style.left).toBe('28.6%')
  codexBar.unmount()

  // Claude 7d / F7d: 48% used -> 52% remaining, 4d 2h (98h) left (58.3%) -> bar 52%, marker 58.3% (right of fill end), orange
  const claude7dWindow = {
    usedPercent: 48,
    windowMinutes: 10_080,
    resetsAt: now + 98 * HOUR_MS,
    resetDescription: null
  }
  const claude7dBar = render(
    <UsageBar usedPercent={48} display="remaining" tone="pace" window={claude7dWindow} now={now} />
  )
  const claude7dFill = expectHtmlElement(
    claude7dBar.container.querySelector('[data-usage-bar] > span > span')
  )
  const claude7dMarker = expectHtmlElement(
    claude7dBar.container.querySelector('[data-usage-reset-marker]')
  )
  expect(claude7dFill.style.width).toBe('52%')
  expect(claude7dMarker.style.left).toBe('58.3%')
  claude7dBar.unmount()

  // Claude 5h: 32% used -> 68% remaining, 2h 12m (132m) left (44%) -> bar 68%, marker 44% (left of fill end), green
  const claude5hWindow = {
    usedPercent: 32,
    windowMinutes: 300,
    resetsAt: now + 132 * 60_000,
    resetDescription: null
  }
  const claude5hBar = render(
    <UsageBar usedPercent={32} display="remaining" tone="pace" window={claude5hWindow} now={now} />
  )
  const claude5hFill = expectHtmlElement(
    claude5hBar.container.querySelector('[data-usage-bar] > span > span')
  )
  const claude5hMarker = expectHtmlElement(
    claude5hBar.container.querySelector('[data-usage-reset-marker]')
  )
  expect(claude5hFill.style.width).toBe('68%')
  expect(claude5hMarker.style.left).toBe('44%')
  claude5hBar.unmount()

  // 20% remaining -> left-aligned 20% fill width; reset reached -> marker at left edge 0%
  const lowAndResetting = render(
    <UsageBar
      usedPercent={80}
      display="remaining"
      tone="pace"
      window={{ usedPercent: 80, windowMinutes: 300, resetsAt: now, resetDescription: null }}
      now={now}
    />
  )
  const lowFill = expectHtmlElement(
    lowAndResetting.container.querySelector('[data-usage-bar] > span > span')
  )
  const resetMarker = expectHtmlElement(
    lowAndResetting.container.querySelector('[data-usage-reset-marker]')
  )
  expect(lowFill.style.width).toBe('20%')
  expect(resetMarker.style.left).toBe('0%')
  lowAndResetting.unmount()

  // Status bar compact Claude group with live data shows 52% · 5h 68% · F 52% with orange/green/orange hues
  const liveClaude: ProviderRateLimits = {
    provider: 'claude',
    status: 'ok',
    weekly: claude7dWindow,
    session: claude5hWindow,
    fableWeekly: { ...claude7dWindow },
    updatedAt: now,
    error: null
  }
  const claudeChip = render(
    <ProviderSegment p={liveClaude} mode="compact" barMode="compact" display="remaining" />
  )
  expect(claudeChip.container.querySelector('[data-usage-claude-group]')?.textContent).toBe(
    '52%·5h 68%·F 52%'
  )
  const hues = [...claudeChip.container.querySelectorAll('.usage-pace-text')].map((el) => {
    const match = expectHtmlElement(el)
      .style.getPropertyValue('--usage-pace-dark')
      .match(/^hsl\((\d+)/)
    return match ? Number(match[1]) : -1
  })
  expect(hues[0]).toBeGreaterThanOrEqual(24)
  expect(hues[0]).toBeLessThanOrEqual(32)
  expect(hues[1]).toBeGreaterThanOrEqual(140)
  expect(hues[1]).toBeLessThanOrEqual(150)
  expect(hues[2]).toBeGreaterThanOrEqual(24)
  expect(hues[2]).toBeLessThanOrEqual(32)
})
