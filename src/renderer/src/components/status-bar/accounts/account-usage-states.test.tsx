// @vitest-environment happy-dom
// Each case is a state whose reading or action has no other place in the account popover.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { ProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { useAppStore } from '@/store/index'
import { createEmptyRateLimitState } from '#shared/agent-usage/rate-limits/rate-limit-state-factory'
import type {
  ProviderRateLimits,
  RateLimitState,
  RateLimitWindow
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { ProviderDetailsMenu } from '../usage/ProviderDetailsMenu'
import type { OwnerUsageRateLimits } from '../usage/use-owner-usage-rate-limits'
import { AntigravitySwitcherMenu } from './AntigravitySwitcherMenu'
import { ClaudeSwitcherMenu } from './ClaudeSwitcherMenu'
import { CodexSwitcherMenu } from './CodexSwitcherMenu'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: async () => ({}) }))
vi.mock('@/runtime/provider-accounts/usage/runtime-claude-reset-grant-client', () => ({
  hostSupportsClaudeResetGrant: async () => true
}))
vi.mock('@/runtime/provider-accounts/usage/runtime-codex-reset-credit-client', () => ({
  hostSupportsCodexResetCredit: async () => true,
  hasUnansweredHostCodexReset: () => false
}))
vi.mock('@/runtime/hosts/capabilities/windows-terminal-capabilities', () => ({
  getWindowsTerminalCapabilityOwnerKey: () => 'host',
  useWindowsTerminalCapabilities: () => ({ wslAvailable: false, wslDistros: [], isLoading: false })
}))

const host = { kind: 'environment' as const, environmentId: 'host' }
const stamp = { createdAt: 1, updatedAt: 1, lastAuthenticatedAt: 1 }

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
import { AccountUsageList, LiveAccountUsage } from './AccountUsageList'

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({
    settings: getDefaultSettings('/fixture'),
    recordFeatureInteraction: vi.fn(),
    usagePercentageDisplay: 'used'
  })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('shows a host reading without claiming System default until the host lists its accounts', async () => {
  await openMenu(<CodexSwitcherMenu codex={reading('codex', 37)} ownerUsage={pairedHost(null)} />)
  expect(screen.getByRole('img', { name: /37% used/ })).toBeDefined()
  expect(screen.queryByText('System default')).toBeNull()
  expect(screen.queryByText(/Manage Accounts/)).toBeNull()
})

const savedAntigravity = pairedHost(
  {},
  {
    antigravityAccounts: [
      {
        accountId: 'a',
        email: 'saved@example.test',
        active: true,
        selected: true,
        rateLimits: reading('antigravity', 12)
      }
    ]
  }
)
const slot = (accountId: string) => ({ accountId, runtime: 'host' as const, wslDistro: null })
const percent = (value: number): object => ({ name: new RegExp(`${value}% used`) })
const pairedClaude = {
  accounts: ['current', 'other'].map((name, index) => ({
    ...stamp,
    id: 'ab'[index],
    email: `${name}@example.test`,
    organizationName: 'Personal',
    authMethod: 'subscription-oauth' as const
  })),
  activeAccountId: 'a'
}
const pairedCodex = {
  accounts: ['current', 'other'].map((name, index) => ({
    ...stamp,
    id: 'ab'[index],
    email: `${name}@example.test`,
    managedHomeRuntime: 'host' as const
  })),
  activeAccountId: 'a',
  activeAccountIdsByRuntime: { host: 'a', wsl: {} }
}

// Why undefined: older hosts name no account on their reading.
it.each([
  ['a', 1],
  ['b', 0],
  [undefined, 1]
])('gives a Codex reading and its resets to the account it names (%s)', async (id, offers) => {
  const codex = reading('codex', 100, {
    planType: 'pro',
    rateLimitResetCredits: { availableCount: 1, nextExpiresAt: null },
    usageMetadata: id ? { readingAccount: slot(id) } : undefined
  })
  await openMenu(
    <CodexSwitcherMenu codex={codex} ownerUsage={pairedHost({ codex: pairedCodex }, { codex })} />
  )
  const [own, spare] = [accountRow(/current@example/), accountRow(/other@example/)]
  const [row, rest] = id === 'b' ? [spare, own] : [own, spare]
  expect(within(row).getByRole('img', percent(100))).toBeDefined()
  expect(within(row).getByText(/^Pro\s1 reset available/)).toBeDefined()
  expect(within(rest).queryByRole('img')).toBeNull()
  await vi.waitFor(() =>
    expect(screen.queryAllByRole('menuitem', { name: 'Use reset' })).toHaveLength(offers)
  )
})

it('keeps a Codex reading of an unlisted account off the current row', async () => {
  const codex = reading('codex', 37, { usageMetadata: { readingAccount: slot('gone') } })
  await openMenu(
    <CodexSwitcherMenu codex={codex} ownerUsage={pairedHost({ codex: pairedCodex }, { codex })} />
  )
  expect(screen.getByRole('img', percent(37)).closest('[role=menuitem]')).toBeNull()
})

it('shows a Claude failure on the account it was tried for', async () => {
  const claude = reading('claude', 0, {
    session: null,
    status: 'error',
    error: 'signed out',
    usageMetadata: { failureKind: 'missing-credentials', attemptedAccount: slot('b') }
  })
  await openMenu(
    <ClaudeSwitcherMenu claude={claude} ownerUsage={pairedHost({ claude: pairedClaude })} />
  )
  expect(accountRow(/other@example/).textContent).toMatch(/sign in/i)
  expect(screen.queryByRole('menuitem', { name: /Sign in: / })).toBeNull()
})

function spentClaude(accountId?: string): ProviderRateLimits {
  return reading('claude', 100, {
    planType: 'max_20x',
    rateLimitResetCredits: { availableCount: 1, nextExpiresAt: null },
    claudeResetGrants: {
      grants: [
        {
          id: 'g',
          kind: 'session',
          resetsLeft: 1,
          endsAt: 4_000_000_000_000,
          clears: ['five_hour']
        }
      ],
      exhausted: ['five_hour']
    },
    usageMetadata: accountId ? { readingAccount: slot(accountId) } : undefined
  })
}

it.each([
  ['a', 1],
  ['b', 0],
  [undefined, 1]
])('offers a Claude reset only for the current account (reading of %s)', async (id, offers) => {
  const claude = spentClaude(id)
  await openMenu(
    <ClaudeSwitcherMenu
      claude={claude}
      ownerUsage={pairedHost({ claude: pairedClaude }, { claude })}
    />
  )
  const row = accountRow(id === 'b' ? /other@example/ : /current@example/)
  expect(within(row).getByRole('img', percent(100))).toBeDefined()
  expect(within(row).getByText(/^Personal \(Ultra\)\s1 .*reset/)).toBeDefined()
  await vi.waitFor(() =>
    expect(screen.queryAllByRole('menuitem', { name: 'Use reset' })).toHaveLength(offers)
  )
})

it.each([
  ['own', 1],
  ['twin', 0],
  ['newest', 0]
])(
  'shows one login saved three times once, with resets only for its own slot (%s)',
  async (id, offers) => {
    const claude = spentClaude(id)
    const accounts = ['own', 'twin', 'newest'].map((name, index) => ({
      ...stamp,
      id: name,
      updatedAt: index,
      email: 'team@example.test',
      organizationUuid: 'org',
      authMethod: 'subscription-oauth' as const
    }))
    const cached = { accountId: 'newest', updatedAt: 1, isFetching: false }
    await openMenu(
      <ClaudeSwitcherMenu
        claude={claude}
        ownerUsage={pairedHost(
          { claude: { accounts, activeAccountId: 'own' } },
          { claude, inactiveClaudeAccounts: [{ ...cached, rateLimits: reading('claude', 12) }] }
        )}
      />
    )
    await act(async () => {})
    expect(within(accountRow(/team@example/)).getByRole('img', percent(100))).toBeDefined()
    expect(screen.getAllByRole('img', { name: /% used/ })).toHaveLength(1)
    expect(screen.queryAllByRole('menuitem', { name: 'Use reset' })).toHaveLength(offers)
  }
)

it.each([
  [undefined, 1],
  ['b', 0]
])('keeps an unnamed Claude reset when the host lists no accounts (%s)', async (id, offers) => {
  const claude = spentClaude(id)
  await openMenu(
    <ClaudeSwitcherMenu
      claude={claude}
      ownerUsage={pairedHost({ claude: { accounts: [], activeAccountId: 'a' } }, { claude })}
    />
  )
  await act(async () => {})
  expect(screen.queryAllByRole('menuitem', { name: 'Use reset' })).toHaveLength(offers)
})

it('leaves a Codex reading unnamed when the host lists no accounts', async () => {
  const codex = reading('codex', 37, { usageMetadata: { readingAccount: slot('a') } })
  const roster = { ...pairedCodex, accounts: [] }
  await openMenu(
    <CodexSwitcherMenu codex={codex} ownerUsage={pairedHost({ codex: roster }, { codex })} />
  )
  expect(screen.getAllByText('System default')).toHaveLength(1)
  expect(screen.getByRole('img', percent(37)).closest('[role=menuitem]')).toBeNull()
})

it('shows the only limit a spare account has', async () => {
  const fableWeekly = {
    usedPercent: 100,
    windowMinutes: 10_080,
    resetsAt: null,
    resetDescription: null
  }
  const rateLimits = reading('claude', 0, { session: null, fableWeekly })
  await openMenu(
    <ClaudeSwitcherMenu
      claude={reading('claude', 37, { usageMetadata: { readingAccount: slot('a') } })}
      ownerUsage={pairedHost(
        { claude: pairedClaude },
        {
          inactiveClaudeAccounts: [{ accountId: 'b', rateLimits, updatedAt: 1, isFetching: false }]
        }
      )}
    />
  )
  expect(
    within(accountRow(/other@example/)).getByRole('img', { name: /Fable.*100% used/ })
  ).toBeDefined()
})

it('keeps the organization in sight only for an address saved twice', async () => {
  const [current, other] = pairedClaude.accounts
  const accounts = [
    { ...current, organizationName: 'Alpha', organizationUuid: 'org-a' },
    { ...other, organizationName: 'Beta', organizationUuid: 'org-b' },
    { ...other, id: 'c', organizationName: 'Gamma', organizationUuid: 'org-c' }
  ]
  await openMenu(
    <ClaudeSwitcherMenu
      claude={reading('claude', 37, { usageMetadata: { readingAccount: slot('a') } })}
      ownerUsage={pairedHost({ claude: { accounts, activeAccountId: 'a' } })}
    />
  )
  expect(screen.getByText('Beta').className).not.toContain('sr-only')
  expect(screen.getByText('Gamma').className).not.toContain('sr-only')
  expect(screen.getByText('Alpha').className).toContain('sr-only')
})

it('shows only Gemini limits for Antigravity, and names the model where there are none', () => {
  const pool = (group: string | undefined, windowMinutes: number, name: string) => ({
    ...limit(10, windowMinutes, 0),
    name,
    ...(group ? { group } : {})
  })
  const others = [
    pool('Claude and GPT models', 10_080, 'b'),
    pool('Claude and GPT models', 300, 'c')
  ]
  const lines = (buckets: ProviderRateLimits['buckets']): (string | null | undefined)[][] => {
    cleanup()
    renderList({ provider: 'antigravity', buckets })
    return [...document.querySelectorAll('[data-usage-limits] > [role=img]')].map((line) => [
      line.textContent?.replace('–', ''),
      line.getAttribute('aria-label')?.replace(/:.*/s, '')
    ])
  }
  expect(
    lines([
      ...others,
      pool('Gemini models', 10_080, 'a'),
      pool('Gemini models', 300, 'd'),
      pool(undefined, 0, 'Tab completion')
    ])
  ).toEqual([
    ['5h', 'Gemini 5h'],
    ['wk', 'Gemini Weekly']
  ])
  expect(lines(others).map(([text]) => text)).toEqual(['Claude/GPT 5h', 'Claude/GPT wk'])
})

it.each([
  ['sign-in-hold', 0],
  ['failed', 1]
] as const)(
  'drops old Antigravity numbers only for a proven sign-out (%s)',
  async (status, bars) => {
    const account = { accountId: 'b', email: 'spare@example.test', active: false }
    const ownerUsage = pairedHost(
      {},
      {
        antigravityAccounts: [
          ...(savedAntigravity.rateLimits.antigravityAccounts ?? []),
          { ...account, rateLimits: reading('antigravity', 37) }
        ],
        inactiveAntigravityReads: [{ accountId: 'b', status }]
      }
    )
    await openMenu(
      <AntigravitySwitcherMenu antigravity={reading('antigravity', 12)} ownerUsage={ownerUsage} />
    )
    const row = within(accountRow(/spare@example/))
    expect(row.queryAllByRole('img', percent(37))).toHaveLength(bars)
    expect(row.queryAllByText('Signed out')).toHaveLength(1 - bars)
  }
)

it('says on hover, not in the row, that a reset cannot be used here', async () => {
  await openMenu(
    <AntigravitySwitcherMenu
      antigravity={reading('antigravity', 100, {
        rateLimitResetCredits: { availableCount: 2, nextExpiresAt: null },
        usageMetadata: { account: { id: 'a', email: 'saved@example.test' } }
      })}
      ownerUsage={savedAntigravity}
    />
  )
  expect(accountRow(/saved@example/).title).toMatch(/2 resets available · claim in Antigravity/)
  expect(screen.queryByRole('menuitem', { name: /Use reset/ })).toBeNull()
  expect(screen.getByText(/2 resets available/).className).toContain('sr-only')
})

it('keeps an unsaved Antigravity login known only by email off the saved account', async () => {
  await openMenu(
    <AntigravitySwitcherMenu
      antigravity={reading('antigravity', 37, {
        usageMetadata: { account: { id: null, email: 'unsaved@example.test' } }
      })}
      ownerUsage={savedAntigravity}
    />
  )
  expect(within(accountRow(/unsaved@example/)).getByRole('img', percent(37))).toBeDefined()
  expect(
    within(accountRow(/^((?!unsaved).)*saved@example/)).getByRole('img', percent(12))
  ).toBeDefined()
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
      ownerUsage={savedAntigravity}
    />
  )
  expect(within(accountRow(/saved@example/)).getByRole('img', percent(12))).toBeDefined()
  expect(accountRow(/Google Cloud|Agent Platform/i).getAttribute('data-current')).toBeNull()
})
function limit(usedPercent: number, windowMinutes: number, resetsAt: number): RateLimitWindow {
  return { usedPercent, windowMinutes, resetsAt, resetDescription: null }
}

function renderList(limits: Partial<ProviderRateLimits>): void {
  const reading: ProviderRateLimits = {
    provider: 'gemini',
    session: null,
    weekly: null,
    status: 'ok',
    error: null,
    updatedAt: 1,
    ...limits
  }
  render(
    <AccountUsageList readings={[reading]} display="used">
      <LiveAccountUsage limits={reading} />
    </AccountUsageList>
  )
}

it('drops a limit to 0% the moment it resets while its countdown follows the spent week', () => {
  vi.useFakeTimers({ now: 1_800_000_000_000 })
  const now = Date.now()
  renderList({
    session: limit(70, 300, now + 3_000),
    weekly: limit(100, 10_080, now + 86_400_000 + 3_000)
  })
  act(() => vi.advanceTimersByTime(2_999))
  expect(screen.getByRole('img', { name: /: 70% used/ })).toBeDefined()
  act(() => vi.advanceTimersByTime(1))
  expect(screen.getByRole('img', { name: /: 0% used.*resets in 1d/s })).toBeDefined()
  expect(screen.getByRole('img', { name: /100% used.*resets in 1d/ })).toBeDefined()
})

it('marks a limit without a time with a dash and promises a start only where use begins it', () => {
  vi.useFakeTimers({ now: 1_800_000_000_000 })
  const now = Date.now()
  const noTime = (used: number, minutes: number) => ({ ...limit(used, minutes, 0), resetsAt: null })
  const pool = (group: string, window: RateLimitWindow) => ({
    ...window,
    name: `${group}${window.windowMinutes}`,
    group
  })
  const lines = (limits: Partial<ProviderRateLimits>): (string | undefined)[][] => {
    cleanup()
    renderList(limits)
    return [...document.querySelectorAll('[data-usage-limits] > [role=img]')].map((line) => [
      line.lastElementChild?.textContent ?? undefined,
      line.getAttribute('aria-label')?.replace(/^.*?: |reset at .*/g, '')
    ])
  }
  const starts = '0% used, starts when you use it'
  expect(
    lines({
      provider: 'antigravity',
      buckets: [
        pool('A', noTime(0, 300)),
        pool('A', noTime(0, 10_080)),
        pool('B', noTime(12, 300)),
        pool('B', limit(5, 10_080, now + 3_600_000)),
        pool('C', limit(0, 300, now - 1_000)),
        pool('D', noTime(0, 300)),
        pool('D', limit(100, 10_080, now + 3_600_000))
      ]
    })
  ).toEqual([
    ['–', starts],
    ['–', starts],
    ['–', '12% used'],
    ['1h', '5% used, resets in 1h'],
    ['–', '0% used, '],
    ['–', expect.stringMatching(/^0% used\nBlocked until/)],
    ['1h', expect.stringMatching(/reached/)]
  ])
  for (const provider of ['claude', 'codex'] as const) {
    expect(lines({ provider, session: noTime(0, 300), weekly: noTime(0, 10_080) })).toEqual([
      ['–', starts],
      ['–', '0% used']
    ])
  }
  expect(lines({ provider: 'zcode', session: noTime(0, 300) })).toEqual([['–', '0% used']])
  expect(lines({ provider: 'claude', session: noTime(Number.NaN, 300) })[0][0]).toBe('')
})

it.each([4, 40])('hides one label per line, not all of them, for %i limits', (count) => {
  const buckets = Array.from({ length: count }, (_, index) => ({
    ...limit(10, 0, 0),
    name: `Model ${10 + index}`
  }))
  renderList({ buckets })
  const hidden = [...document.querySelectorAll<HTMLElement>('[data-usage-label]')]
  expect(hidden).toHaveLength(count)
  expect(hidden.map((label) => label.dataset.widest).join('')).toHaveLength(count * 8)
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
