// @vitest-environment happy-dom
import { act, cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '../../ui/dropdown-menu'
import { TooltipProvider } from '../../ui/tooltip'
import type { CodexSwitcherMenu } from '../accounts/CodexSwitcherMenu'
import { UsageRosterPanel } from './UsageRosterPanel'
import { StatusBarUsageArea } from '../StatusBarUsageArea'
import { ProviderSegment } from './StatusBarProviderSegment'
import { sortUsageRosterProviders } from './usage-headline-sections'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'

const actionReadings: (ProviderRateLimits | null)[] = []
vi.mock('../accounts/CodexSwitcherMenu', () => ({
  CodexSwitcherMenu: ({
    codex,
    triggerContent
  }: React.ComponentProps<typeof CodexSwitcherMenu>) => {
    actionReadings.push(codex)
    return <div role="menuitem">{triggerContent}</div>
  }
}))

const HOUR = 3_600_000
const NOW = Date.UTC(2026, 11, 24, 12)

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  actionReadings.length = 0
})

it('does not mount account drill-ins while the owner cannot provide account actions', () => {
  function Panel({ available }: { available: boolean }) {
    return (
      <TooltipProvider>
        <DropdownMenu open>
          <DropdownMenuTrigger>Usage</DropdownMenuTrigger>
          <DropdownMenuContent>
            <UsageRosterPanel
              providers={[
                {
                  provider: 'claude',
                  status: 'error',
                  session: null,
                  weekly: null,
                  error: 'Unavailable',
                  updatedAt: 1,
                  usageMetadata: { unverifiableOwner: true }
                }
              ]}
              resetNow={0}
              display="used"
              actionsAvailable={available}
              isRefreshing={false}
              onRefresh={() => {}}
              onOpenProvider={() => {}}
              onSignIn={() => {}}
              canSignIn={() => false}
              onManageAccounts={() => {}}
              onUsageDetails={() => {}}
              renderRow={() => <button>Host account drill-in</button>}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      </TooltipProvider>
    )
  }
  const { rerender } = render(<Panel available={false} />)
  expect(screen.queryByRole('button', { name: 'Host account drill-in' })).toBeNull()
  rerender(<Panel available />)
  expect(screen.getByRole('button', { name: 'Host account drill-in' })).toBeTruthy()
})

it('sorts readings worst-first and places error and placeholder chips at the end', () => {
  const reading = (
    provider: ProviderRateLimits['provider'],
    usedPercent: number,
    extra?: Partial<ProviderRateLimits>
  ): ProviderRateLimits => ({
    provider,
    status: 'ok',
    session: { usedPercent, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: 1,
    error: null,
    ...extra
  })
  const providers: ProviderRateLimits[] = [
    reading('claude', 83, {
      fableWeekly: {
        usedPercent: 90,
        windowMinutes: 10_080,
        resetsAt: null,
        resetDescription: null
      }
    }),
    reading('codex', 87),
    reading('antigravity', 46),
    {
      provider: 'opencode-go',
      status: 'error',
      session: null,
      weekly: null,
      updatedAt: 1,
      error: 'HTTP 500'
    },
    reading('grok', 16),
    reading('cursor', 0),
    reading('copilot', 1),
    {
      provider: 'gemini',
      status: 'error',
      session: null,
      weekly: null,
      updatedAt: 0,
      error: 'Not configured',
      usageMetadata: {
        ownerNotSetUp: { kind: 'not-configured', ownerLabel: 'remote', signInSavedHereOnly: false }
      }
    }
  ]

  expect(sortUsageRosterProviders(providers).map((p) => p.provider)).toEqual([
    'codex',
    'claude',
    'antigravity',
    'grok',
    'copilot',
    'cursor',
    'opencode-go',
    'gemini'
  ])
})

it('keeps Antigravity in the popover with -- when signed out or switching', () => {
  const signedOut: ProviderRateLimits = {
    provider: 'antigravity',
    status: 'unavailable',
    session: null,
    weekly: null,
    updatedAt: 1,
    error: 'Sign in with agy',
    usageMetadata: { failureKind: 'missing-credentials' }
  }
  const switching: ProviderRateLimits = {
    provider: 'antigravity',
    status: 'fetching',
    session: null,
    weekly: null,
    updatedAt: 0,
    error: null
  }
  function Roster({ provider }: { provider: ProviderRateLimits }) {
    return (
      <TooltipProvider>
        <DropdownMenu open>
          <DropdownMenuTrigger>Usage</DropdownMenuTrigger>
          <DropdownMenuContent>
            <UsageRosterPanel
              providers={[provider]}
              resetNow={0}
              display="used"
              isRefreshing={false}
              onRefresh={() => {}}
              onOpenProvider={() => {}}
              onSignIn={() => {}}
              canSignIn={(id) => id === 'antigravity'}
              onManageAccounts={() => {}}
              onUsageDetails={() => {}}
              renderRow={(_p, row) => <div data-switcher="antigravity">{row}</div>}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      </TooltipProvider>
    )
  }

  const { rerender } = render(<Roster provider={signedOut} />)
  expect(screen.getByText('Antigravity')).toBeTruthy()
  expect(document.querySelector('[data-usage-placeholder]')?.textContent).toBe('--')

  rerender(<Roster provider={switching} />)
  expect(screen.getByText('Antigravity')).toBeTruthy()
  expect(document.querySelector('[data-usage-placeholder]')?.textContent).toBe('--')
  expect(document.querySelector('[data-switcher="antigravity"]')).not.toBeNull()
})

const RESET = NOW + 40.5 * HOUR
const limit = (usedPercent: number, windowMinutes: number, resetsAt = RESET): RateLimitWindow => ({
  usedPercent,
  windowMinutes,
  resetsAt,
  resetDescription: null
})
const agent = (
  provider: ProviderRateLimits['provider'],
  extra: Partial<ProviderRateLimits>
): ProviderRateLimits => ({
  provider,
  status: 'ok',
  session: null,
  weekly: null,
  updatedAt: NOW,
  error: null,
  ...extra
})
const pool = (group: string, usedPercent: number, windowMinutes: number) => ({
  ...limit(usedPercent, windowMinutes),
  name: `${group} ${windowMinutes}`,
  group
})
const spend = {
  unit: 'currency' as const,
  enabled: true,
  disabledReason: null,
  resetsAt: null,
  balance: null,
  currencyCode: 'USD',
  spent: 12,
  spendLimit: null,
  spentPercent: null
}

function renderRow(p: ProviderRateLimits): HTMLElement {
  render(
    <TooltipProvider>
      <DropdownMenu open>
        <DropdownMenuTrigger>Usage</DropdownMenuTrigger>
        <DropdownMenuContent>
          <UsageRosterPanel
            providers={[p]}
            resetNow={0}
            display="used"
            isRefreshing={false}
            onRefresh={() => {}}
            onOpenProvider={() => {}}
            onSignIn={() => {}}
            canSignIn={() => true}
            onManageAccounts={() => {}}
            onUsageDetails={() => {}}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </TooltipProvider>
  )
  return screen
    .getAllByRole('menuitem')
    .find((item) => item.querySelector('svg, img') && !item.matches('button'))!
}

const IN = ', resets in 1d 16h'

it.each<[string, ProviderRateLimits, string[]]>([
  [
    'three limits',
    agent('claude', {
      session: limit(64, 300),
      weekly: limit(94, 10_080),
      fableWeekly: limit(99, 10_080)
    }),
    [`5h: 64% used${IN}`, `Weekly: 94% used${IN}`]
  ],
  [
    'Fable only',
    agent('claude', { fableWeekly: limit(96, 10_080) }),
    [`Fable weekly limit: 96% used${IN}`]
  ],
  [
    'used up and blocked',
    agent('codex', { session: limit(12, 300), weekly: limit(100, 10_080) }),
    [
      `5h: 12% used\nBlocked until the weekly limit resets in 1d 16h${IN}`,
      `Weekly limit reached · 100% used${IN}`
    ]
  ],
  [
    'two Antigravity groups',
    agent('antigravity', {
      buckets: [
        pool('Gemini Models', 8, 300),
        pool('Gemini Models', 24, 10_080),
        pool('Claude and GPT models', 97, 10_080)
      ]
    }),
    [`Gemini 5h: 8% used${IN}`, `Gemini Weekly: 24% used${IN}`]
  ],
  [
    'named limits',
    agent('cursor', {
      buckets: [
        { ...limit(64, 43_200), name: 'Cursor Models' },
        { ...limit(100, 43_200), name: 'Other Models' }
      ]
    }),
    [`Cursor Models: 64% used${IN}`, `Other Models limit reached · 100% used${IN}`]
  ],
  [
    'a failed refresh',
    agent('codex', { status: 'error', error: 'HTTP 500', session: limit(18, 300) }),
    [`5h: 18% used${IN}`]
  ]
])('shows the status bar number as one of two lines: %s', (_name, p, lines) => {
  const row = renderRow(p)
  const read = within(row)
    .getAllByRole('img')
    .map((line) => line.getAttribute('aria-label'))
  expect(read).toEqual(lines)
  cleanup()
  const chip = render(<ProviderSegment p={p} display="used" mode="compact" />).container.textContent
  const number = /\d+%/.exec(chip ?? '')?.[0]
  expect(read.some((line) => line?.includes(`${number} used`))).toBe(true)
})

it.each<[string, ProviderRateLimits, string]>([
  [
    'sign-in',
    agent('claude', { status: 'error', error: 'Not signed in' }),
    'Claudenot signed inSign in'
  ],
  ['loading', agent('claude', { status: 'fetching' }), 'ClaudeLoading usage…'],
  ['no reading', agent('codex', {}), 'CodexNo usage data'],
  [
    'failed read',
    agent('opencode-go', { status: 'error', error: 'HTTP 500' }),
    'OpenCode GoRefresh failed'
  ],
  [
    'API key',
    agent('claude', {
      apiSpend: {
        day: '2026-12-24',
        costUsd: 4.2,
        tokens: 1_234_000,
        pricesKnown: true,
        partlyUnpriced: false
      }
    }),
    'ClaudeAPI key · est.today ~$4.20 · 1.2M tok'
  ],
  [
    'cloud billing',
    agent('antigravity', { usageMetadata: { chatBilledMethod: 'gemini-api-key' } }),
    'AntigravityGemini API keypay per use'
  ],
  ['spend', agent('opencode-go', { extraUsage: spend }), 'OpenCode Go$12.00 spent'],
  [
    'prepaid',
    agent('deepseek', {
      prepaidBalance: {
        available: true,
        entries: [{ currencyCode: 'USD', total: 12, granted: 2, toppedUp: 10 }]
      }
    }),
    'DeepSeek$12.00($10.00 topped up · $2.00 granted)'
  ]
])('keeps what a row without limits says: %s', (_name, p, text) => {
  expect(renderRow(p).textContent).toBe(text)
})

it.each([
  ['alone', null, '0%'],
  ['under a used-up week', limit(100, 10_080, NOW + 24 * HOUR), '100%']
])('drops an open 5h limit to 0% the moment it resets, %s', async (_name, weekly, chip) => {
  vi.useFakeTimers({ now: NOW })
  // Why: every width reads 0 here, which would collapse the chip.
  vi.stubGlobal('ResizeObserver', undefined)
  const reading = agent('codex', { session: limit(70, 300, NOW + 60_000), weekly })
  const shown = {
    canSignInFromUsageRow: (_id: ProviderRateLimits['provider']) => false,
    hasVisibleUsageMeters: true,
    isProviderRefreshing: (_id: ProviderRateLimits['provider']) => false,
    remoteOwner: null,
    rosterProviders: [reading],
    usageMenuOpen: true,
    usagePercentageDisplay: 'used',
    usageSurface: 'menu'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: omitted fields are only falsy flags or uncalled handlers.
  const controller = shown as React.ComponentProps<typeof StatusBarUsageArea>['controller']
  render(<StatusBarUsageArea controller={controller} />)
  await act(() => vi.dynamicImportSettled())
  const line = (): string | null =>
    document.querySelector('[data-usage-limits] [role=img]')!.getAttribute('aria-label')
  expect(line()).toContain('5h: 70% used')

  act(() => vi.advanceTimersByTime(60_000))

  expect(line()).toContain('5h: 0% used')
  const trigger = document.querySelector('[data-usage-trigger]')
  expect(trigger?.textContent).toContain(chip)
  expect(actionReadings.length).toBeGreaterThan(1)
  expect(actionReadings.every((p) => p === reading)).toBe(true)
  vi.unstubAllGlobals()
})
