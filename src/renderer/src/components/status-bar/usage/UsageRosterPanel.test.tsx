// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '../../ui/dropdown-menu'
import { TooltipProvider } from '../../ui/tooltip'
import { useAppStore } from '@/store/index'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { UsageRosterPanel } from './UsageRosterPanel'
import { ProviderPanel } from './provider-usage-panel'
import { UsageRefreshButton, useProviderUsageRefresh } from './UsageRefreshButton'
import { sortUsageRosterProviders } from './usage-headline-sections'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'

vi.mock('./usage-meter', () => ({
  UsageDisplayToggle: () => null,
  UsageBar: () => null,
  UsageValue: () => null
}))
afterEach(cleanup)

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
              display="used"
              statusBarUsageMode="verbose"
              actionsAvailable={available}
              isRefreshing={false}
              onStatusBarUsageModeChange={() => {}}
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
              display="used"
              statusBarUsageMode="compact"
              isRefreshing={false}
              onStatusBarUsageModeChange={() => {}}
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

it('renders refresh in ProviderPanel when unavailable and shows Refreshing state', () => {
  const onRefresh = vi.fn()
  const unavailable: ProviderRateLimits = {
    provider: 'copilot',
    status: 'unavailable',
    session: null,
    weekly: null,
    updatedAt: 1,
    error: 'Sign in with gh auth login'
  }
  const { rerender } = render(
    <TooltipProvider>
      <ProviderPanel
        p={unavailable}
        refreshButton={
          <UsageRefreshButton providerName="Copilot" isRefreshing={false} onRefresh={onRefresh} />
        }
      />
    </TooltipProvider>
  )
  fireEvent.click(screen.getByRole('button', { name: 'Refresh Copilot usage' }))
  expect(onRefresh).toHaveBeenCalledTimes(1)

  rerender(
    <TooltipProvider>
      <ProviderPanel
        p={{
          ...unavailable,
          status: 'ok',
          session: { usedPercent: 10, windowMinutes: 300, resetsAt: null, resetDescription: null },
          error: null
        }}
        isRefreshing
      />
    </TooltipProvider>
  )
  expect(screen.getByText('Refreshing…')).toBeTruthy()
})

it('deduplicates rapid provider refreshes and restores fetching state on IPC rejection', async () => {
  const pending = Promise.withResolvers<void>()
  const refreshLocal = vi.fn(() => pending.promise)
  const { result, rerender } = renderHook(
    ({ isAllRefreshing }: { isAllRefreshing: boolean }) =>
      useProviderUsageRefresh({
        canRefresh: true,
        isAllRefreshing,
        refreshRemote: null,
        refreshLocal
      }),
    { initialProps: { isAllRefreshing: false } }
  )
  let first!: Promise<void>
  let second!: Promise<void>
  act(() => {
    first = result.current.handleRefreshProvider('cursor')
    second = result.current.handleRefreshProvider('cursor')
  })
  expect(refreshLocal).toHaveBeenCalledTimes(1)
  pending.resolve()
  await act(async () => {
    await Promise.all([first, second])
  })
  rerender({ isAllRefreshing: true })
  await act(async () => {
    await result.current.handleRefreshProvider('cursor')
  })
  expect(refreshLocal).toHaveBeenCalledTimes(1)

  const prevApi = window.api
  const ok = (provider: 'claude' | 'codex'): ProviderRateLimits => ({
    provider,
    status: 'ok',
    session: { usedPercent: 42, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: 100,
    error: null
  })
  const initialClaude = ok('claude')
  const initialCodex = ok('codex')
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      ...prevApi,
      rateLimits: {
        ...prevApi?.rateLimits,
        refreshClaudeForTarget: vi.fn().mockRejectedValue(new Error('ipc down')),
        refreshCodexForTarget: vi.fn().mockRejectedValue(new Error('ipc down'))
      }
    }
  })
  try {
    useAppStore.setState({
      rateLimits: createEmptyRateLimitState({ claude: initialClaude, codex: initialCodex })
    })
    await useAppStore
      .getState()
      .refreshClaudeRateLimitsForTarget({ runtime: 'host', wslDistro: null })
    await useAppStore
      .getState()
      .refreshCodexRateLimitsForTarget({ runtime: 'host', wslDistro: null })
    expect(useAppStore.getState().rateLimits.claude).toBe(initialClaude)
    expect(useAppStore.getState().rateLimits.codex).toBe(initialCodex)
  } finally {
    errorSpy.mockRestore()
    Object.defineProperty(window, 'api', { configurable: true, value: prevApi })
  }
})
