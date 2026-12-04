import { expect, it } from 'vitest'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { hostUsageRows } from './host-usage-rows'

const reading = (
  provider: ProviderRateLimits['provider'],
  accountId?: string | null
): ProviderRateLimits => ({
  provider,
  session: { usedPercent: 10, windowMinutes: 300, resetsAt: 1, resetDescription: null },
  weekly: null,
  updatedAt: 1,
  status: 'ok',
  error: null,
  ...(accountId === undefined
    ? {}
    : { usageMetadata: { readingAccount: { accountId, runtime: 'host', wslDistro: null } } })
})
const account = (id: string, email: string, displayName?: string) => ({
  id,
  email,
  displayName,
  authMethod: 'subscription-oauth' as const,
  createdAt: 0,
  updatedAt: 0,
  lastAuthenticatedAt: 0
})
const roster = {
  accounts: [account('a', 'a@example.com', 'Side project'), account('b', 'b@example.com')],
  activeAccountId: 'a',
  systemDefaultEmail: 'me@example.com'
}
const inactive = (accountId: string) => ({
  accountId,
  rateLimits: reading('claude'),
  updatedAt: 1,
  isFetching: false
})
const labels = (rows: ReturnType<typeof hostUsageRows>) =>
  rows.map((row) => [row.key, row.accountId, row.accountLabel, row.inactive])

it('names the account each reading came from, once per account', () => {
  const accounts = {
    claude: {
      roster,
      inactiveAccounts: [inactive('a'), inactive('b'), inactive('claude-system-default')]
    }
  }
  expect(labels(hostUsageRows([reading('claude', 'b'), reading('cursor')], accounts))).toEqual([
    ['claude', 'b', 'b@example.com', true],
    ['claude:a', 'a', 'Side project', false],
    ['claude:claude-system-default', null, 'me@example.com', true],
    ['cursor', null, null, false]
  ])
  // Only explicit host metadata identifies the system-default login.
  expect(
    labels(
      hostUsageRows([reading('claude', null)], { claude: { roster, inactiveAccounts: [] } })
    ).slice(0, 1)
  ).toEqual([['claude', null, 'me@example.com', true]])
  expect(
    labels(hostUsageRows([reading('claude')], { claude: { roster, inactiveAccounts: [] } })).slice(
      0,
      1
    )
  ).toEqual([['claude', null, null, true]])
  // A verified default can be named even if it is the only login.
  const single = {
    claude: { roster: { ...roster, accounts: [], activeAccountId: null }, inactiveAccounts: [] }
  }
  expect(labels(hostUsageRows([reading('claude', null)], single))).toEqual([
    ['claude', null, 'me@example.com', false]
  ])
})

it('does not label an unknown saved account as the system default', () => {
  const [row] = hostUsageRows([reading('claude', 'missing')], {
    claude: { roster, inactiveAccounts: [] }
  })
  expect(row.accountLabel).toBeNull()
})

it('does not label a WSL default reading with the desktop default', () => {
  const limits = reading('claude', null)
  limits.usageMetadata!.readingAccount!.runtime = 'wsl'
  const [row] = hostUsageRows([limits], { claude: { roster, inactiveAccounts: [] } })
  expect(row.accountLabel).toBeNull()
})

it('does not identify an account when its roster is unavailable', () => {
  const [row] = hostUsageRows([reading('claude', null)], {
    claude: { roster, inactiveAccounts: [], rosterKnown: false }
  })
  expect(row.accountLabel).toBeNull()
})

it('does not guess an active account for an older reading without metadata', () => {
  const [row] = hostUsageRows([reading('claude')], { claude: { roster, inactiveAccounts: [] } })
  expect(row.accountLabel).toBeNull()
})

it('shows configured accounts with unavailable or loading readings even without a selected provider', () => {
  const now = 1_800_000_000_000
  const rows = hostUsageRows(
    [],
    {
      claude: {
        roster,
        inactiveAccounts: [{ accountId: 'a', rateLimits: null, updatedAt: 0, isFetching: true }]
      }
    },
    now
  )
  expect(rows.map((row) => [row.accountId, row.limits.status])).toEqual([
    ['a', 'fetching'],
    ['b', 'unavailable']
  ])
})

it('does not show an old inactive reading as current usage', () => {
  const now = 1_800_000_000_000
  const old = { ...reading('claude'), updatedAt: now - 31 * 60_000 }
  const rows = hostUsageRows(
    [reading('claude', 'b')],
    {
      claude: {
        roster,
        inactiveAccounts: [
          { accountId: 'a', rateLimits: old, updatedAt: old.updatedAt, isFetching: false }
        ]
      }
    },
    now
  )
  const row = rows.find((item) => item.accountId === 'a')!
  expect([row.limits.session, row.snapshotState, row.lastUpdatedAt]).toEqual([
    null,
    'stale',
    old.updatedAt
  ])
})

it('does not show a failed cached reading as current usage', () => {
  const now = 1_800_000_000_000
  const failed = {
    ...reading('claude'),
    updatedAt: now - 60_000,
    status: 'error' as const,
    error: 'refresh failed'
  }
  const rows = hostUsageRows(
    [reading('claude', 'b')],
    {
      claude: {
        roster,
        inactiveAccounts: [
          { accountId: 'a', rateLimits: failed, updatedAt: failed.updatedAt, isFetching: false }
        ]
      }
    },
    now
  )
  const row = rows.find((item) => item.accountId === 'a')!
  expect([row.limits.session, row.snapshotState, row.lastUpdatedAt]).toEqual([
    null,
    'error',
    failed.updatedAt
  ])
})

it('does not render an errored selected account snapshot as a current meter', () => {
  const now = 1_800_000_000_000
  const failed = {
    ...reading('claude', 'a'),
    updatedAt: now - 60_000,
    status: 'error' as const,
    error: 'refresh failed'
  }
  const [row] = hostUsageRows([failed], { claude: { roster, inactiveAccounts: [] } }, now)
  expect([row.limits.session, row.snapshotState, row.lastUpdatedAt]).toEqual([
    null,
    'error',
    failed.updatedAt
  ])
})

it('does not label an inactive WSL default snapshot as the desktop default', () => {
  const now = 1_800_000_000_000
  const wsl = { ...reading('claude', null), updatedAt: now }
  wsl.usageMetadata!.readingAccount!.runtime = 'wsl'
  const rows = hostUsageRows(
    [reading('claude', 'a')],
    {
      claude: {
        roster,
        inactiveAccounts: [
          { accountId: 'claude-system-default', rateLimits: wsl, updatedAt: now, isFetching: false }
        ]
      }
    },
    now
  )
  expect(rows.find((row) => row.key === 'claude:claude-system-default')?.accountLabel).toBeNull()
})

it('schedules reset-credit expiry only while credits are available', async () => {
  const { hostUsageClockTimes } = await import('./host-usage-rows')
  const expiry = 1_800_000_100_000
  const base = reading('codex')
  const times = [0, 1, 2].map((count) =>
    hostUsageClockTimes([
      { ...base, rateLimitResetCredits: { availableCount: count, nextExpiresAt: expiry } }
    ]).includes(expiry)
  )
  expect(times).toEqual([false, true, true])
})

it('suppresses cached meters when the provider reports usage unavailable', () => {
  const now = 1_800_000_000_000
  const unavailable = { ...reading('claude', 'a'), updatedAt: now, status: 'unavailable' as const }
  const [row] = hostUsageRows([unavailable], { claude: { roster, inactiveAccounts: [] } }, now)
  expect([row.limits.session, row.snapshotState]).toEqual([null, 'unavailable'])
})

it.each(['claude', 'codex'] as const)(
  'scopes %s roster, cached accounts, and selection to each runtime and distro',
  (provider) => {
    const now = 1_800_000_000_000
    const accounts = [
      {
        ...account('host', 'host@example.com'),
        managedAuthRuntime: 'host',
        managedHomeRuntime: 'host',
        wslDistro: null
      },
      {
        ...account('ubuntu', 'ubuntu@example.com'),
        managedAuthRuntime: 'wsl',
        managedHomeRuntime: 'wsl',
        wslDistro: 'Ubuntu'
      },
      {
        ...account('debian', 'debian@example.com'),
        managedAuthRuntime: 'wsl',
        managedHomeRuntime: 'wsl',
        wslDistro: 'Debian'
      }
    ]
    const scopedRoster = {
      accounts,
      activeAccountId: 'host',
      activeAccountIdsByRuntime: { host: 'host', wsl: { Ubuntu: 'ubuntu', Debian: null } }
    }
    const cached = accounts.map((entry) => ({
      accountId: entry.id,
      rateLimits: { ...reading(provider, entry.id), updatedAt: now },
      updatedAt: now,
      isFetching: false
    }))
    const get = (runtime: 'host' | 'wsl', wslDistro: string | null, id: string | null) => {
      const limits = {
        ...reading(provider, id),
        updatedAt: now,
        usageMetadata: { readingAccount: { accountId: id, runtime, wslDistro } }
      }
      return hostUsageRows(
        [limits],
        {
          [provider]: {
            roster: scopedRoster,
            inactiveAccounts: cached,
            usageTarget: { runtime, wslDistro }
          }
        },
        now
      )
    }
    expect(get('host', null, 'host').map((row) => row.accountId)).toEqual(['host'])
    const ubuntu = get('wsl', 'Ubuntu', 'ubuntu')
    expect(ubuntu.map((row) => row.accountId)).toEqual(['ubuntu'])
    expect(ubuntu[0].inactive).toBe(false)
    const debian = get('wsl', 'Debian', null)
    expect(debian.map((row) => row.accountId)).toEqual([null, 'debian'])
    expect(debian[0].inactive).toBe(false)
    expect(debian[1].inactive).toBe(true)
  }
)

it('removes only elapsed usage windows while keeping a still-current window', () => {
  const now = 1_800_000_000_000
  const limits = {
    ...reading('claude', 'a'),
    updatedAt: now - 5 * 60_000,
    session: { ...reading('claude').session!, resetsAt: now - 1 },
    weekly: { ...reading('claude').session!, resetsAt: now + 60_000 }
  }
  const [row] = hostUsageRows([limits], { claude: { roster, inactiveAccounts: [] } }, now)
  expect(row.limits.session).toBeNull()
  expect(row.limits.weekly).not.toBeNull()
  expect(row.snapshotState).toBe('reset')
})

it.each([0, 1, 2])('does not present stale credit-only readings with %s credits', (count) => {
  const now = 1_800_000_000_000
  const limits = {
    ...reading('codex'),
    session: null,
    updatedAt: now - 31 * 60_000,
    rateLimitResetCredits: { availableCount: count, nextExpiresAt: now + 60_000 }
  }
  const [row] = hostUsageRows([limits], {}, now)
  expect(row.snapshotState).toBe('stale')
  expect(row.limits.rateLimitResetCredits).toBeUndefined()
})

it('does not use a cached reading stamped for another runtime or account', () => {
  const now = 1_800_000_000_000
  const foreign = {
    ...reading('claude', 'a'),
    updatedAt: now,
    session: { ...reading('claude').session!, resetsAt: now + 60_000 },
    usageMetadata: {
      readingAccount: { accountId: 'a', runtime: 'wsl' as const, wslDistro: 'Ubuntu' }
    }
  }
  const rows = hostUsageRows(
    [],
    {
      claude: {
        roster,
        usageTarget: { runtime: 'host', wslDistro: null },
        inactiveAccounts: [
          { accountId: 'a', rateLimits: foreign, updatedAt: now, isFetching: false }
        ]
      }
    },
    now
  )
  expect(rows.find((row) => row.accountId === 'a')?.limits.session).toBeNull()
})

it('keeps an unchanged current reading stable across renders', () => {
  const now = 1_800_000_000_000
  const current = {
    ...reading('claude', 'a'),
    updatedAt: now,
    session: { ...reading('claude').session!, resetsAt: now + 60_000 }
  }
  const rows = hostUsageRows([current], { claude: { roster, inactiveAccounts: [] } }, now)
  expect(rows[0].limits).toBe(current)
})

it('keeps a partially reset reading stable until another window expires', () => {
  const now = 1_800_000_000_000
  const current = {
    ...reading('claude', 'a'),
    updatedAt: now,
    session: { ...reading('claude').session!, resetsAt: now - 1 },
    weekly: { ...reading('claude').session!, resetsAt: now + 60_000 }
  }
  const makeRow = (time: number) =>
    hostUsageRows([current], { claude: { roster, inactiveAccounts: [] } }, time)[0]
  expect(makeRow(now).limits).toBe(makeRow(now + 1).limits)
  expect(makeRow(now + 60_001).limits).not.toBe(makeRow(now).limits)
})

it('does not show a current meter from a different runtime under this host', () => {
  const now = 1_800_000_000_000
  const foreign = {
    ...reading('claude', 'a'),
    updatedAt: now,
    usageMetadata: {
      readingAccount: { accountId: 'a', runtime: 'wsl' as const, wslDistro: 'Ubuntu' }
    }
  }
  const [row] = hostUsageRows(
    [foreign],
    { claude: { roster, usageTarget: { runtime: 'host', wslDistro: null }, inactiveAccounts: [] } },
    now
  )
  expect(row.limits.session).toBeNull()
  expect(row.accountLabel).toBeNull()
  expect(row.inactive).toBe(true)
})

it('removes a reset window from other usage providers too', () => {
  const now = 1_800_000_000_000
  const limits = {
    ...reading('cursor'),
    updatedAt: now,
    session: { ...reading('cursor').session!, resetsAt: now - 1 },
    weekly: { ...reading('cursor').session!, resetsAt: now + 60_000 }
  }
  const [row] = hostUsageRows([limits], {}, now)
  expect(row.limits.session).toBeNull()
  expect(row.limits.weekly).not.toBeNull()
  expect(row.snapshotState).toBe('reset')
})

it.each([0, 1, 2])('does not claim %s credits remain after a credit expiry', (count) => {
  const now = 1_800_000_000_000
  const limits = {
    ...reading('codex'),
    session: null,
    updatedAt: now - 60_000,
    rateLimitResetCredits: { availableCount: count, nextExpiresAt: now - 1 }
  }
  const [row] = hostUsageRows([limits], {}, now)
  expect(row.creditsExpired).toBe(count > 0)
  if (count > 0) {
    expect(row.limits.rateLimitResetCredits).toBeNull()
  }
})

it.each(['claude', 'codex'] as const)(
  'keeps a metadata-free host default cache for %s only on host',
  (provider) => {
    const now = 1_800_000_000_000
    const legacy = {
      ...reading(provider),
      updatedAt: now,
      session: { ...reading(provider).session!, resetsAt: now + 60_000 }
    }
    const cache = [
      {
        accountId: `${provider}-system-default`,
        rateLimits: legacy,
        updatedAt: now,
        isFetching: false
      }
    ]
    const own = {
      roster,
      inactiveAccounts: cache,
      usageTarget: { runtime: 'host' as const, wslDistro: null }
    }
    const host = hostUsageRows([], { [provider]: own }, now)
    expect(
      host.find((row) => row.key === `${provider}:${provider}-system-default`)?.limits.session
        ?.usedPercent
    ).toBe(10)
    const wsl = hostUsageRows(
      [],
      { [provider]: { ...own, usageTarget: { runtime: 'wsl', wslDistro: 'Ubuntu' } } },
      now
    )
    expect(wsl.some((row) => row.key === `${provider}:${provider}-system-default`)).toBe(false)
    const stampedWsl = {
      ...legacy,
      usageMetadata: {
        readingAccount: { accountId: null, runtime: 'wsl' as const, wslDistro: 'Ubuntu' }
      }
    }
    const wslStamped = hostUsageRows(
      [],
      {
        [provider]: {
          ...own,
          usageTarget: { runtime: 'wsl', wslDistro: 'Ubuntu' },
          inactiveAccounts: [{ ...cache[0], rateLimits: stampedWsl }]
        }
      },
      now
    )
    expect(wslStamped.some((row) => row.key === `${provider}:${provider}-system-default`)).toBe(
      false
    )
  }
)

it.each(['claude', 'codex'] as const)(
  'matches %s WSL distro names case-insensitively for roster, selection and reading',
  (provider) => {
    const now = 1_800_000_000_000
    const a = {
      ...account('wsl', 'wsl@example.com'),
      managedAuthRuntime: 'wsl' as const,
      managedHomeRuntime: 'wsl' as const,
      wslDistro: 'Ubuntu'
    }
    const r = {
      accounts: [a],
      activeAccountId: null,
      activeAccountIdsByRuntime: { host: null, wsl: { Ubuntu: 'wsl' } }
    }
    const limits = {
      ...reading(provider, 'wsl'),
      updatedAt: now,
      session: { ...reading(provider).session!, resetsAt: now + 60_000 },
      usageMetadata: {
        readingAccount: { accountId: 'wsl', runtime: 'wsl' as const, wslDistro: 'ubuntu' }
      }
    }
    const [row] = hostUsageRows(
      [limits],
      {
        [provider]: {
          roster: r,
          usageTarget: { runtime: 'wsl', wslDistro: 'UBUNTU' },
          inactiveAccounts: []
        }
      },
      now
    )
    expect(row.limits.session?.usedPercent).toBe(10)
    expect(row.accountLabel).toBe('wsl@example.com')
    expect(row.inactive).toBe(false)
  }
)

it('retains an unknown WSL target reading without guessing an ambiguous distro', () => {
  const now = 1_800_000_000_000
  const ubuntu = {
    ...account('u', 'u@example.com'),
    managedAuthRuntime: 'wsl' as const,
    wslDistro: 'Ubuntu'
  }
  const debian = {
    ...account('d', 'd@example.com'),
    managedAuthRuntime: 'wsl' as const,
    wslDistro: 'Debian'
  }
  const r = {
    accounts: [ubuntu, debian],
    activeAccountId: null,
    activeAccountIdsByRuntime: { host: null, wsl: { Ubuntu: 'u', Debian: 'd' } }
  }
  const limits = {
    ...reading('claude', 'u'),
    updatedAt: now,
    session: { ...reading('claude').session!, resetsAt: now + 60_000 },
    usageMetadata: { readingAccount: { accountId: 'u', runtime: 'wsl' as const, wslDistro: null } }
  }
  const [row] = hostUsageRows(
    [limits],
    {
      claude: { roster: r, usageTarget: { runtime: 'wsl', wslDistro: null }, inactiveAccounts: [] }
    },
    now
  )
  expect(row.limits.session?.usedPercent).toBe(10)
  expect(row.accountLabel).toBeNull()
  expect(row.selectionUnknown).toBe(true)
  expect(row.inactive).toBe(true)
})

it('withholds a host reading whose known account belongs to WSL', () => {
  const now = 1_800_000_000_000
  const r = {
    ...roster,
    accounts: [
      {
        ...account('wsl', 'wsl@example.com'),
        managedAuthRuntime: 'wsl' as const,
        wslDistro: 'Ubuntu'
      }
    ]
  }
  const limits = {
    ...reading('claude', 'wsl'),
    updatedAt: now,
    session: { ...reading('claude').session!, resetsAt: now + 60_000 }
  }
  const [row] = hostUsageRows(
    [limits],
    {
      claude: { roster: r, usageTarget: { runtime: 'host', wslDistro: null }, inactiveAccounts: [] }
    },
    now
  )
  expect(row.limits.session).toBeNull()
  expect(row.accountLabel).toBeNull()
})

it('withholds a cache entry whose stamped account differs from its cache key', () => {
  const now = 1_800_000_000_000
  const foreign = {
    ...reading('claude', 'b'),
    updatedAt: now,
    session: { ...reading('claude').session!, resetsAt: now + 60_000 }
  }
  const rows = hostUsageRows(
    [],
    {
      claude: {
        roster,
        usageTarget: { runtime: 'host', wslDistro: null },
        inactiveAccounts: [
          { accountId: 'a', rateLimits: foreign, updatedAt: now, isFetching: false }
        ]
      }
    },
    now
  )
  expect(rows.find((row) => row.accountId === 'a')?.limits.session).toBeNull()
  expect(rows.find((row) => row.accountId === 'b')?.limits.session).toBeNull()
})

it('does not guess a default Codex selection for an ambiguous WSL target', () => {
  const now = 1_800_000_000_000
  const ubuntu = {
    ...account('u', 'u@example.com'),
    managedHomeRuntime: 'wsl' as const,
    wslDistro: 'Ubuntu'
  }
  const debian = {
    ...account('d', 'd@example.com'),
    managedHomeRuntime: 'wsl' as const,
    wslDistro: 'Debian'
  }
  const r = {
    accounts: [ubuntu, debian],
    activeAccountId: null,
    activeAccountIdsByRuntime: { host: null, wsl: { Ubuntu: 'u', Debian: 'd' } }
  }
  const limits = {
    ...reading('codex', null),
    updatedAt: now,
    session: { ...reading('codex').session!, resetsAt: now + 60_000 },
    usageMetadata: { readingAccount: { accountId: null, runtime: 'wsl' as const, wslDistro: null } }
  }
  const [row] = hostUsageRows(
    [limits],
    {
      codex: { roster: r, usageTarget: { runtime: 'wsl', wslDistro: null }, inactiveAccounts: [] }
    },
    now
  )
  expect(row.limits.session?.usedPercent).toBe(10)
  expect(row.accountLabel).toBeNull()
  expect(row.selectionUnknown).toBe(true)
  expect(row.inactive).toBe(true)
})

it('does not guess between conflicting case variants for the same Codex distro', () => {
  const now = 1_800_000_000_000
  const r = {
    accounts: [
      { ...account('u', 'u@example.com'), managedHomeRuntime: 'wsl' as const, wslDistro: 'Ubuntu' }
    ],
    activeAccountId: null,
    activeAccountIdsByRuntime: { host: null, wsl: { Ubuntu: 'u', ubuntu: 'different' } }
  }
  const limits = {
    ...reading('codex', 'u'),
    updatedAt: now,
    session: { ...reading('codex').session!, resetsAt: now + 60_000 },
    usageMetadata: {
      readingAccount: { accountId: 'u', runtime: 'wsl' as const, wslDistro: 'ubuntu' }
    }
  }
  const [row] = hostUsageRows(
    [limits],
    {
      codex: {
        roster: r,
        usageTarget: { runtime: 'wsl', wslDistro: 'Ubuntu' },
        inactiveAccounts: []
      }
    },
    now
  )
  expect(row.selectionUnknown).toBe(true)
  expect(row.inactive).toBe(true)
})

it.each(['claude', 'codex'] as const)(
  'retains a default-WSL reading for %s without a confirmed mismatch',
  (provider) => {
    const now = 1_800_000_000_000
    const item = {
      ...account('wsl', 'wsl@example.com'),
      managedAuthRuntime: 'wsl' as const,
      managedHomeRuntime: 'wsl' as const,
      wslDistro: 'Ubuntu'
    }
    const r = {
      accounts: [item],
      activeAccountId: null,
      activeAccountIdsByRuntime: { host: null, wsl: { Ubuntu: 'wsl' } }
    }
    const limits = {
      ...reading(provider, 'wsl'),
      updatedAt: now,
      session: { ...reading(provider).session!, resetsAt: now + 60_000 },
      usageMetadata: {
        readingAccount: { accountId: 'wsl', runtime: 'wsl' as const, wslDistro: null }
      }
    }
    const [row] = hostUsageRows(
      [limits],
      {
        [provider]: {
          roster: r,
          usageTarget: { runtime: 'wsl', wslDistro: null },
          inactiveAccounts: []
        }
      },
      now
    )
    expect(row.limits.session?.usedPercent).toBe(10)
  }
)

it.each(['claude', 'codex'] as const)(
  'keeps the explicit %s default WSL selection separate from a named distro',
  (provider) => {
    const now = 1_800_000_000_000
    const item = {
      ...account('wsl', 'wsl@example.com'),
      managedAuthRuntime: 'wsl' as const,
      managedHomeRuntime: 'wsl' as const,
      wslDistro: 'Ubuntu'
    }
    const roster = {
      accounts: [item],
      activeAccountId: null,
      activeAccountIdsByRuntime: { host: null, wsl: { __default__: null, Ubuntu: 'wsl' } }
    }
    const limits = {
      ...reading(provider, null),
      updatedAt: now,
      session: { ...reading(provider).session!, resetsAt: now + 60_000 },
      usageMetadata: {
        readingAccount: { accountId: null, runtime: 'wsl' as const, wslDistro: null }
      }
    }
    const [row] = hostUsageRows(
      [limits],
      {
        [provider]: {
          roster,
          usageTarget: { runtime: 'wsl', wslDistro: null },
          inactiveAccounts: []
        }
      },
      now
    )
    expect(row.limits.session?.usedPercent).toBe(10)
    expect(row.inactive).toBe(false)
    expect(row.selectionUnknown).toBe(false)
  }
)
