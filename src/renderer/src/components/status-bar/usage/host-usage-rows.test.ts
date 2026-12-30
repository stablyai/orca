import { expect, it } from 'vitest'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { createEmptyRateLimitState } from '#shared/agent-usage/rate-limits/rate-limit-state-factory'
import { unpairedUsageDistros } from './host-usage-runtime-match'
import { hostUsageRows, pairedNativeUsageRows } from './host-usage-rows'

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

it('does not guess an active account for an older reading without metadata', () => {
  const [row] = hostUsageRows([reading('claude')], { claude: { roster, inactiveAccounts: [] } })
  expect(row.accountLabel).toBeNull()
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
    1_799_998_140_000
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
    1_799_999_940_000
  ])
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
    expect(ubuntu[0].pinnedWslDistro).toBe('Ubuntu')
    const debian = get('wsl', 'Debian', null)
    expect(debian.map((row) => row.accountId)).toEqual([null, 'debian'])
    expect(debian[0].inactive).toBe(false)
    expect(debian[1].inactive).toBe(true)
  }
)

it('retains the expired zero window in the source reading while withholding stale quota', () => {
  const now = 1_800_000_000_000
  const limits = {
    ...reading('claude', 'a'),
    updatedAt: now - 31 * 60_000,
    session: { ...reading('claude').session!, usedPercent: 0, resetsAt: now - 1 }
  }
  const [row] = hostUsageRows([limits], { claude: { roster, inactiveAccounts: [] } }, now)
  expect(row.limits.session).toBeNull()
  expect(row.snapshotState).toBe('stale')
  expect(row.resetReading?.session).toEqual(limits.session)
})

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
  expect(row.limits.weekly?.usedPercent).toBe(10)
  expect(row.snapshotState).toBe('reset')
})

it.each(['claude', 'codex'] as const)(
  'keeps a host section on native %s accounts while the live reading is for a WSL distro',
  (provider) => {
    const now = 1_800_000_000_000
    const host = { runtime: 'host' as const, wslDistro: null }
    const ubuntu = { runtime: 'wsl' as const, wslDistro: 'Ubuntu' }
    const accounts = [
      { ...account('host', 'host@example.com'), managedAuthRuntime: 'host', wslDistro: null },
      { ...account('saved', 'saved@example.com'), managedAuthRuntime: 'host', wslDistro: null },
      { ...account('ubuntu', 'ubuntu@example.com'), managedAuthRuntime: 'wsl', wslDistro: 'Ubuntu' }
    ].map((entry) => ({ ...entry, managedHomeRuntime: entry.managedAuthRuntime }))
    const stamped = (accountId: string | null, runtime: typeof host | typeof ubuntu) => ({
      ...reading(provider),
      updatedAt: now,
      session: {
        usedPercent: 40,
        windowMinutes: 300,
        resetsAt: now + 60_000,
        resetDescription: null
      },
      usageMetadata: { readingAccount: { accountId, ...runtime } }
    })
    const cache = (id: string | null, usedPercent: number) => {
      const limits = stamped(id, host)
      return {
        accountId: id ?? `${provider}-system-default`,
        rateLimits: { ...limits, session: { ...limits.session, usedPercent } },
        updatedAt: now,
        isFetching: false
      }
    }
    const rowsFor = (hostSelection: string | null) => ({
      roster: {
        accounts,
        activeAccountId: hostSelection,
        activeAccountIdsByRuntime: { host: hostSelection, wsl: { Ubuntu: 'ubuntu' } }
      },
      rosterKnown: true,
      inactiveAccounts: [cache('host', 12), cache('saved', 23), cache(null, 34)]
    })
    const local = hostUsageRows(
      [stamped('ubuntu', ubuntu)],
      { [provider]: { ...rowsFor('host'), usageTarget: host, liveTarget: ubuntu } },
      now
    )
    const paired = pairedNativeUsageRows(
      { [provider]: { ...rowsFor(null), usageTarget: ubuntu } },
      now
    )
    const quotas = (rows: typeof local) =>
      rows.map((row) => [row.accountId, row.inactive, row.limits.session?.usedPercent])
    expect(quotas(local)).toEqual([
      ['host', false, 12],
      ['saved', true, 23],
      [null, true, 34]
    ])
    expect(quotas(paired)).toEqual([
      ['host', true, 12],
      ['saved', true, 23],
      [null, false, 34]
    ])
  }
)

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

it('withholds an unnamed WSL reading from a named distro', () => {
  const now = 1_800_000_000_000
  const limits = {
    ...reading('claude', null),
    updatedAt: now,
    session: {
      usedPercent: 90,
      windowMinutes: 300,
      resetsAt: now + 60_000,
      resetDescription: null
    },
    usageMetadata: { readingAccount: { accountId: null, runtime: 'wsl' as const, wslDistro: null } }
  }
  const multiple = {
    accounts: [],
    activeAccountId: null,
    activeAccountIdsByRuntime: { host: null, wsl: { Ubuntu: null, Debian: null } }
  }
  const [row] = hostUsageRows(
    [limits],
    {
      claude: {
        roster: multiple,
        inactiveAccounts: [],
        usageTarget: { runtime: 'wsl', wslDistro: 'Ubuntu' }
      }
    },
    now
  )
  expect(row.limits.session).toBeNull()
})

it('withholds an unstamped WSL reading from a named distro', () => {
  const now = 1_800_000_000_000
  const limits = {
    ...reading('claude'),
    updatedAt: now,
    session: { usedPercent: 55, windowMinutes: 300, resetsAt: now + 60_000, resetDescription: null }
  }
  const [row] = hostUsageRows(
    [limits],
    {
      claude: { roster, inactiveAccounts: [], usageTarget: { runtime: 'wsl', wslDistro: 'Ubuntu' } }
    },
    now
  )
  expect(row.limits.session).toBeNull()
})

it('allows ordinary host clock skew but withholds far-future quota readings', () => {
  const now = 1_800_000_000_000
  const limits = {
    ...reading('claude'),
    updatedAt: now + 5_000,
    session: {
      usedPercent: 55,
      windowMinutes: 300,
      resetsAt: now + 45 * 60_000,
      resetDescription: null
    }
  }
  expect(hostUsageRows([limits], {}, now)[0].limits.session).toEqual(limits.session)
  const [row] = hostUsageRows([{ ...limits, updatedAt: now + 5 * 60_000 }], {}, now)
  expect(row.snapshotState).toBe('stale')
  expect(row.limits.session).toBeNull()
})

it('withholds expired credits while retaining a live usage window', () => {
  const now = 1_800_000_000_000
  const limits = {
    ...reading('codex'),
    updatedAt: now - 1,
    session: {
      usedPercent: 55,
      windowMinutes: 300,
      resetsAt: now + 60_000,
      resetDescription: null
    },
    rateLimitResetCredits: { availableCount: 1, nextExpiresAt: now }
  }
  const [row] = hostUsageRows([limits], {}, now)
  expect(row.creditsExpired).toBe(true)
  expect(row.limits.rateLimitResetCredits).toBeNull()
  expect(row.limits.session?.usedPercent).toBe(55)
})

it('withholds an unstamped cached WSL reading', () => {
  const now = 1_800_000_000_000
  const wsl = {
    ...account('wsl', 'wsl@example.com'),
    managedAuthRuntime: 'wsl' as const,
    wslDistro: 'Ubuntu'
  }
  const limits = {
    ...reading('claude'),
    updatedAt: now,
    session: { usedPercent: 55, windowMinutes: 300, resetsAt: now + 60_000, resetDescription: null }
  }
  const [row] = hostUsageRows(
    [],
    {
      claude: {
        roster: { ...roster, accounts: [wsl] },
        inactiveAccounts: [
          { accountId: 'wsl', rateLimits: limits, updatedAt: now, isFetching: false }
        ],
        usageTarget: { runtime: 'wsl', wslDistro: 'Ubuntu' }
      }
    },
    now
  )
  expect(row.limits.session).toBeNull()
})

it('treats selection as unknown when the reading belongs to another runtime', () => {
  const now = 1_800_000_000_000
  const limits = {
    ...reading('claude', 'a'),
    updatedAt: now,
    session: { usedPercent: 45, windowMinutes: 300, resetsAt: now + 60_000, resetDescription: null }
  }
  const [row] = hostUsageRows(
    [limits],
    {
      claude: { roster, inactiveAccounts: [], usageTarget: { runtime: 'wsl', wslDistro: 'Ubuntu' } }
    },
    now
  )
  expect([row.selectionUnknown, row.inactive, row.accountLabel, row.limits.session]).toEqual([
    true,
    true,
    null,
    null
  ])
})

it('retains a first failed WSL attempt without attributing unowned quota', () => {
  const ubuntu = {
    ...account('ubuntu', 'ubuntu@example.com'),
    managedAuthRuntime: 'wsl' as const,
    wslDistro: 'Ubuntu'
  }
  const attempt = { accountId: 'ubuntu', runtime: 'wsl' as const, wslDistro: 'Ubuntu' }
  const failed: ProviderRateLimits = {
    ...reading('claude'),
    session: null,
    status: 'error',
    error: 'failed',
    usageMetadata: { attemptedAccount: attempt }
  }
  const own = {
    roster: {
      ...roster,
      accounts: [ubuntu],
      activeAccountIdsByRuntime: { host: null, wsl: { Ubuntu: null } }
    },
    usageTarget: { runtime: 'wsl' as const, wslDistro: 'Ubuntu' },
    inactiveAccounts: [{ accountId: 'ubuntu', rateLimits: failed, updatedAt: 0, isFetching: false }]
  }
  const row = hostUsageRows([], { claude: own }).find((item) => item.accountId === 'ubuntu')!
  expect([row.snapshotState, row.limits.session]).toEqual(['error', null])
  const unowned = {
    ...failed,
    status: 'ok' as const,
    error: null,
    session: reading('claude').session
  }
  const unknownRow = hostUsageRows([], {
    claude: { ...own, inactiveAccounts: [{ ...own.inactiveAccounts[0], rateLimits: unowned }] }
  }).find((item) => item.accountId === 'ubuntu')!
  expect([unknownRow.snapshotState, unknownRow.limits.session]).toEqual([null, null])
})

it('attributes a native failure to the selected login without exposing its cached quota', () => {
  const failed: ProviderRateLimits = {
    ...reading('claude'),
    status: 'error',
    error: 'failed',
    usageMetadata: { attemptedAccount: { accountId: 'a', runtime: 'host', wslDistro: null } }
  }
  const rows = hostUsageRows([failed], { claude: { roster, inactiveAccounts: [] } })
  expect(rows.filter((row) => row.accountId === 'a')).toMatchObject([
    { key: 'claude', inactive: false, limits: { status: 'error', error: 'failed', session: null } }
  ])
})

it('attaches a first failed live attempt to the Ubuntu account that made it', () => {
  const ubuntu = {
    ...account('ubuntu', 'ubuntu@example.com'),
    managedAuthRuntime: 'wsl' as const,
    wslDistro: 'Ubuntu'
  }
  const failedFor = (wslDistro: string): ProviderRateLimits => ({
    ...reading('claude'),
    session: null,
    status: 'error',
    error: 'failed',
    usageMetadata: { attemptedAccount: { accountId: 'ubuntu', runtime: 'wsl', wslDistro } }
  })
  const own = {
    roster: {
      ...roster,
      accounts: [ubuntu],
      activeAccountIdsByRuntime: { host: null, wsl: { Ubuntu: 'ubuntu' } }
    },
    usageTarget: { runtime: 'wsl' as const, wslDistro: 'Ubuntu' },
    inactiveAccounts: []
  }
  const [row] = hostUsageRows([failedFor('Ubuntu')], { claude: own })
  expect([row.accountId, row.inactive, row.snapshotState]).toEqual(['ubuntu', false, 'error'])
  const [other] = hostUsageRows([failedFor('Debian')], { claude: own })
  expect([other.accountId, other.snapshotState]).toEqual([null, null])
})

it('uses a saved Ubuntu account reading stamped for Ubuntu and rejects one stamped for Debian', () => {
  const now = 1_800_000_000_000
  const ubuntu = {
    ...account('ubuntu', 'ubuntu@example.com'),
    managedAuthRuntime: 'wsl' as const,
    wslDistro: 'Ubuntu'
  }
  const cachedFor = (wslDistro: string) => ({
    accountId: 'ubuntu',
    rateLimits: {
      ...reading('claude'),
      updatedAt: now,
      session: {
        usedPercent: 33,
        windowMinutes: 300,
        resetsAt: now + 60_000,
        resetDescription: null
      },
      usageMetadata: { readingAccount: { accountId: 'ubuntu', runtime: 'wsl' as const, wslDistro } }
    },
    updatedAt: now,
    isFetching: false
  })
  const rowFor = (wslDistro: string) =>
    hostUsageRows(
      [],
      {
        claude: {
          roster: {
            ...roster,
            accounts: [ubuntu],
            activeAccountIdsByRuntime: { host: null, wsl: { Ubuntu: null } }
          },
          usageTarget: { runtime: 'wsl', wslDistro: 'Ubuntu' },
          inactiveAccounts: [cachedFor(wslDistro)]
        }
      },
      now
    ).find((row) => row.accountId === 'ubuntu')
  expect(rowFor('Ubuntu')?.limits.session?.usedPercent).toBe(33)
  expect(rowFor('Debian')?.limits.session).toBeNull()
})

it('marks the selected host account as read elsewhere while a WSL runtime is live', () => {
  const live = {
    ...reading('claude'),
    usageMetadata: {
      readingAccount: { accountId: 'a', runtime: 'wsl' as const, wslDistro: 'Ubuntu' }
    }
  }
  const rows = hostUsageRows([live], {
    claude: {
      roster,
      inactiveAccounts: [],
      usageTarget: { runtime: 'host', wslDistro: null },
      liveTarget: { runtime: 'wsl', wslDistro: 'Ubuntu' }
    }
  })
  expect(rows.map((row) => [row.accountId, row.inactive, row.usageElsewhere])).toEqual([
    ['a', false, true],
    ['b', true, false]
  ])
})

it('groups selected local WSL targets once and yields to an existing paired distro', () => {
  const local = createEmptyRateLimitState({
    claudeTarget: { runtime: 'wsl', wslDistro: 'Ubuntu' },
    codexTarget: { runtime: 'wsl', wslDistro: null },
    codex: {
      ...reading('codex'),
      usageMetadata: { readingAccount: { runtime: 'wsl', wslDistro: 'ubuntu', accountId: null } }
    }
  })
  expect(unpairedUsageDistros(local, ['Debian'])).toEqual(['Ubuntu'])
  expect(unpairedUsageDistros(local, ['UBUNTU'])).toEqual([])
  expect(unpairedUsageDistros({ ...local, codex: null }, ['Ubuntu'])).toEqual([])
})

it('does not infer a different distro from the sole saved login when a default read names its owner', () => {
  const limits = {
    ...reading('claude'),
    usageMetadata: {
      readingAccount: { runtime: 'wsl' as const, wslDistro: 'Ubuntu', accountId: null }
    }
  }
  const debian = {
    ...account('debian', 'debian@example.com'),
    managedAuthRuntime: 'wsl' as const,
    wslDistro: 'Debian'
  }
  const rows = hostUsageRows([limits], {
    claude: {
      roster: {
        accounts: [debian],
        activeAccountId: null,
        activeAccountIdsByRuntime: { host: null, wsl: { __default__: null, Debian: 'debian' } }
      },
      usageTarget: { runtime: 'wsl', wslDistro: null },
      inactiveAccounts: []
    }
  })
  expect(rows.map((row) => row.accountId)).toEqual([null])
  expect(rows[0].inactive).toBe(false)
  expect(rows[0].pinnedWslDistro).toBeUndefined()
})

it.each(['Ubuntu', undefined])(
  'uses the resolved WSL roster and selection with section distro %s',
  (verifiedDistro) => {
    const limits = {
      ...reading('codex'),
      usageMetadata: {
        readingAccount: { runtime: 'wsl' as const, wslDistro: 'Ubuntu', accountId: 'a' }
      }
    }
    const rows = hostUsageRows(
      [limits],
      {
        codex: {
          roster: {
            accounts: roster.accounts.map((entry) => ({
              ...entry,
              managedHomeRuntime: 'wsl' as const,
              wslDistro: 'Ubuntu'
            })),
            activeAccountId: null,
            activeAccountIdsByRuntime: { host: null, wsl: { __default__: null, Ubuntu: 'a' } }
          },
          usageTarget: { runtime: 'wsl', wslDistro: null },
          verifiedDistro,
          inactiveAccounts: []
        }
      },
      0
    )
    expect(rows[0].pinnedWslDistro).toBeUndefined()
    expect(
      rows.map((row) => [row.accountId, row.inactive, row.limits.session?.usedPercent])
    ).toEqual([
      ['a', false, 10],
      ['b', true, undefined]
    ])
  }
)
