// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '../../ui/dropdown-menu'
import { TooltipProvider } from '../../ui/tooltip'
import { UsageRosterPanel } from './UsageRosterPanel'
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

it('focuses a provider refresh action with R without selecting the row', () => {
  const onRefreshProvider = vi.fn()
  const provider: ProviderRateLimits = {
    provider: 'codex',
    status: 'ok',
    session: {
      usedPercent: 100,
      windowMinutes: 300,
      resetsAt: null,
      resetDescription: null
    },
    weekly: null,
    updatedAt: 1,
    error: null
  }

  render(
    <TooltipProvider>
      <DropdownMenu open>
        <DropdownMenuTrigger>Usage</DropdownMenuTrigger>
        <DropdownMenuContent>
          <UsageRosterPanel
            providers={[provider]}
            display="used"
            statusBarUsageMode="verbose"
            isRefreshing={false}
            onStatusBarUsageModeChange={() => {}}
            onRefresh={() => {}}
            onRefreshProvider={onRefreshProvider}
            onOpenProvider={() => {}}
            onSignIn={() => {}}
            canSignIn={() => false}
            onManageAccounts={() => {}}
            onUsageDetails={() => {}}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </TooltipProvider>
  )

  const row = screen.getByRole('menuitem', { name: /Codex/ })
  row.focus()
  fireEvent.keyDown(row, { key: 'r' })

  expect(document.activeElement).toBe(screen.getByRole('button', { name: /Refresh Codex usage/ }))
  expect(onRefreshProvider).not.toHaveBeenCalled()
})
