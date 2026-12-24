// @vitest-environment happy-dom
// Each case is a state whose reading or action has no other place in the account popover.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { ProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { useAppStore } from '@/store/index'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type {
  ProviderRateLimits,
  RateLimitState
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { ProviderDetailsMenu } from '../usage/ProviderDetailsMenu'
import type { OwnerUsageRateLimits } from '../usage/use-owner-usage-rate-limits'
import { AntigravitySwitcherMenu } from './AntigravitySwitcherMenu'
import { ClaudeSwitcherMenu } from './ClaudeSwitcherMenu'
import { CodexSwitcherMenu } from './CodexSwitcherMenu'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: async () => ({}) }))
vi.mock('@/runtime/hosts/capabilities/windows-terminal-capabilities', () => ({
  getWindowsTerminalCapabilityOwnerKey: () => 'host',
  useWindowsTerminalCapabilities: () => ({ wslAvailable: false, wslDistros: [], isLoading: false })
}))

const host = { kind: 'environment' as const, environmentId: 'host' }
const stamp = { createdAt: 1, updatedAt: 1, lastAuthenticatedAt: 1 }
const openSettingsTarget = vi.fn()

function reading(
  provider: ProviderRateLimits['provider'],
  percent: number,
  extra: Partial<ProviderRateLimits> = {}
): ProviderRateLimits {
  return {
    provider,
    session: { usedPercent: percent, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    status: 'ok',
    error: null,
    updatedAt: 1,
    ...extra
  }
}

function pairedHost(
  accounts: Partial<ProviderAccountsSnapshot> | null,
  limits: Partial<RateLimitState> = {}
): OwnerUsageRateLimits {
  const rateLimits = createEmptyRateLimitState(limits)
  const none = { accounts: [], activeAccountId: null }
  return {
    owner: { target: host, wslHostDistro: null },
    rateLimits,
    accounts: accounts && { claude: none, codex: none, rateLimits, ...accounts },
    remoteOwner: { environmentId: 'host', label: 'Paired host' },
    refreshRemote: null
  }
}

async function openMenu(menu: React.ReactElement): Promise<void> {
  render(<TooltipProvider>{menu}</TooltipProvider>)
  fireEvent.pointerDown(screen.getByRole('button'), { button: 0, ctrlKey: false })
  await screen.findByRole('menu')
}
const accountRow = (name: RegExp): HTMLElement => screen.getByRole('menuitem', { name })

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({
    settings: getDefaultSettings('/fixture'),
    openSettingsTarget,
    openSettingsPage: vi.fn(),
    recordFeatureInteraction: vi.fn(),
    usagePercentageDisplay: 'used'
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('shows a host reading without claiming System default until the host lists its accounts', async () => {
  await openMenu(<CodexSwitcherMenu codex={reading('codex', 37)} ownerUsage={pairedHost(null)} />)
  expect(screen.getByRole('img', { name: /37% used/ })).toBeDefined()
  expect(screen.queryByText('System default')).toBeNull()
  expect(screen.queryByText(/Manage Accounts/)).toBeNull()
})

it('puts a reading on the account it was read from, not on the current one', async () => {
  const account = { ...stamp, authMethod: 'subscription-oauth' as const }
  const claude = {
    accounts: [
      { ...account, id: 'a', email: 'current@example.test' },
      { ...account, id: 'b', email: 'other@example.test' }
    ],
    activeAccountId: 'a'
  }
  const readingAccount = { accountId: 'b', runtime: 'host' as const, wslDistro: null }
  await openMenu(
    <ClaudeSwitcherMenu
      claude={reading('claude', 37, { usageMetadata: { readingAccount } })}
      ownerUsage={pairedHost({ claude })}
    />
  )
  expect(within(accountRow(/other@example/)).getByRole('img', { name: /37% used/ })).toBeDefined()
  expect(within(accountRow(/current@example/)).queryByRole('img', { name: /% used/ })).toBeNull()
})

it('sends a signed-out paired Claude account to that host for its sign-in', async () => {
  const claude = {
    accounts: [
      {
        ...stamp,
        id: 'a',
        email: 'out@example.test',
        authMethod: 'subscription-oauth' as const,
        needsSignIn: true as const
      }
    ],
    activeAccountId: 'a'
  }
  await openMenu(
    <ClaudeSwitcherMenu
      claude={reading('claude', 0, { session: null, status: 'error', error: 'signed out' })}
      ownerUsage={pairedHost({ claude })}
    />
  )
  fireEvent.click(screen.getByRole('menuitem', { name: /Sign in: / }))
  expect(openSettingsTarget).toHaveBeenCalledWith(
    expect.objectContaining({ sectionId: 'accounts-claude', hostScope: host })
  )
})

it('keeps Use reset a menu item of its own beside the current account', async () => {
  const none = { accounts: [], activeAccountId: null }
  Object.assign(window, {
    api: {
      codexAccounts: { list: async () => none },
      claudeAccounts: { list: async () => none },
      rateLimits: { fetchInactiveCodexAccounts: async () => {} }
    }
  })
  const spent = reading('codex', 100, {
    rateLimitResetCredits: { availableCount: 1, nextExpiresAt: null }
  })
  await openMenu(
    <CodexSwitcherMenu
      codex={spent}
      ownerUsage={{
        ...pairedHost(null, { codex: spent }),
        owner: { target: { kind: 'local' }, wslHostDistro: null },
        remoteOwner: null
      }}
    />
  )
  const reset = await screen.findByRole('menuitem', { name: /Use reset/ })
  expect(reset.parentElement?.closest('[role=menuitem]')).toBeNull()
  // The current row takes keyboard focus, so its limits can be read.
  expect(accountRow(/System default/).hasAttribute('data-disabled')).toBe(false)
})

it('shows Google Cloud billing apart from the saved account and its cached limits', async () => {
  await openMenu(
    <AntigravitySwitcherMenu
      antigravity={reading('antigravity', 0, {
        session: null,
        status: 'unavailable',
        usageMetadata: { chatBilledMethod: 'agent-platform', account: { id: null, email: null } }
      })}
      ownerUsage={pairedHost(
        {},
        {
          antigravityAccounts: [
            {
              accountId: 'a',
              email: 'saved@example.test',
              active: true,
              selected: true,
              rateLimits: reading('antigravity', 37)
            }
          ]
        }
      )}
    />
  )
  expect(within(accountRow(/saved@example/)).getByRole('img', { name: /37% used/ })).toBeDefined()
  expect(accountRow(/Google Cloud|Agent Platform/i).getAttribute('data-current')).toBeNull()
})

it('keeps the balance of an agent without accounts, and why a reading failed', async () => {
  const entries = [{ currencyCode: 'USD', total: 12.5, toppedUp: 10, granted: 2.5 }]
  await openMenu(
    <ProviderDetailsMenu
      provider={reading('deepseek', 0, {
        session: null,
        status: 'error',
        error: 'Network error',
        prepaidBalance: { available: true, entries }
      })}
      ariaLabel="Details"
    />
  )
  expect(screen.getAllByText(/12\.50/)[0]).toBeDefined()
  expect(screen.getByText(/showing cached data/)).toBeDefined()
})
