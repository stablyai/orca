import { describe, expect, it } from 'vitest'
import type {
  ProviderRateLimits,
  RateLimitState
} from '../../shared/agent-usage/rate-limits/rate-limit-types'
import { formatAccountUsage } from './account-usage-format'
import { type AccountsUsageSnapshot, buildAccountUsageRows } from './account-usage-rows'

const NOW = Date.UTC(2026, 9, 24, 12, 0)
const HOUR = 3_600_000

function limits(
  provider: ProviderRateLimits['provider'],
  overrides: Partial<ProviderRateLimits> = {}
): ProviderRateLimits {
  return {
    provider,
    session: null,
    weekly: null,
    updatedAt: NOW,
    error: null,
    status: 'ok',
    ...overrides
  }
}

function snapshot(rateLimits: Partial<RateLimitState>): AccountsUsageSnapshot {
  return {
    claude: {
      accounts: [
        {
          id: 'a1',
          email: 'work@example.com',
          authMethod: 'subscription-oauth',
          createdAt: 0,
          updatedAt: 0,
          lastAuthenticatedAt: 0
        },
        {
          id: 'a2',
          email: 'home@example.com',
          authMethod: 'subscription-oauth',
          createdAt: 0,
          updatedAt: 0,
          lastAuthenticatedAt: 0
        }
      ],
      activeAccountId: 'a1'
    },
    codex: { accounts: [], activeAccountId: null },
    rateLimits: {
      claude: null,
      codex: null,
      opencodeGo: null,
      kimi: null,
      antigravity: null,
      minimax: null,
      grok: null,
      cursor: null,
      zcode: null,
      muse: null,
      minimaxCookieConfigured: false,
      minimaxApiKeyConfigured: false,
      opencodeGoApiKeyConfigured: false,
      grokAuthConfigured: false,
      cursorAuthConfigured: false,
      claudeTarget: { runtime: 'host', wslDistro: null },
      codexTarget: { runtime: 'host', wslDistro: null },
      inactiveClaudeAccounts: [],
      inactiveCodexAccounts: [],
      ...rateLimits
    }
  }
}

const SESSION = {
  usedPercent: 41,
  windowMinutes: 300,
  resetsAt: NOW + 2 * HOUR,
  resetDescription: null
}

describe('account usage rows', () => {
  it('attributes active and inactive Claude usage to each managed account', () => {
    const rows = buildAccountUsageRows(
      snapshot({
        claude: limits('claude', {
          session: SESSION,
          weekly: {
            usedPercent: 30,
            windowMinutes: 10080,
            resetsAt: NOW + 50 * HOUR,
            resetDescription: null
          }
        }),
        inactiveClaudeAccounts: [
          {
            accountId: 'a2',
            rateLimits: limits('claude', {
              status: 'unavailable',
              error: 'Sign in again to use this account.'
            }),
            updatedAt: NOW,
            isFetching: false
          }
        ],
        codex: limits('codex', { status: 'unavailable', error: 'Codex CLI not found' })
      })
    )

    expect(rows.filter((row) => row.agent === 'claude')).toEqual([
      {
        agent: 'claude',
        accountId: 'a1',
        label: 'work@example.com',
        email: 'work@example.com',
        active: true,
        status: 'ok',
        error: null,
        windows: [
          {
            kind: 'session',
            name: '5h',
            usedPercent: 41,
            windowMinutes: 300,
            resetsAt: '2026-10-24T14:00:00.000Z'
          },
          {
            kind: 'weekly',
            name: '7d',
            usedPercent: 30,
            windowMinutes: 10080,
            resetsAt: '2026-10-26T14:00:00.000Z'
          }
        ],
        updatedAt: '2026-10-24T12:00:00.000Z'
      },
      expect.objectContaining({
        accountId: 'a2',
        active: false,
        status: 'unavailable',
        error: 'Sign in again to use this account.',
        windows: []
      })
    ])
    expect(formatAccountUsage(rows, NOW)).toBe(
      [
        'Claude',
        '  work@example.com (active)  5h 41% (resets in 2h 0m)  7d 30% (resets in 2d 2h)',
        '  home@example.com           Sign in again to use this account.',
        '',
        'No usage',
        '  Codex: Codex CLI not found'
      ].join('\n')
    )
  })

  it('lists a managed account whose usage was never read', () => {
    const rows = buildAccountUsageRows(snapshot({ claude: limits('claude', { session: SESSION }) }))

    expect(rows.find((row) => row.accountId === 'a2')).toEqual({
      agent: 'claude',
      accountId: 'a2',
      label: 'home@example.com',
      email: 'home@example.com',
      active: false,
      status: 'unavailable',
      error: 'No usage read yet; run with --fresh.',
      windows: [],
      updatedAt: null
    })
    expect(formatAccountUsage(rows, NOW)).toBe(
      [
        'Claude',
        '  work@example.com (active)  5h 41% (resets in 2h 0m)',
        '  home@example.com           No usage read yet; run with --fresh.'
      ].join('\n')
    )
  })

  it('does not point back to --fresh for an account the host skipped or failed to read', () => {
    const rows = buildAccountUsageRows(
      snapshot({ claude: limits('claude', { session: SESSION }) }),
      {
        fresh: true
      }
    )

    expect(rows.find((row) => row.accountId === 'a2')?.error).toBe(
      'No usage read yet: the host reads unselected accounts at most once a minute, or this read failed. Try again in a minute.'
    )
    expect(rows.find((row) => row.accountId === 'a1')?.error).toBeNull()
  })

  it('attributes the active usage to the account selected for the WSL rate-limit target', () => {
    const base = snapshot({
      claude: limits('claude', { session: SESSION }),
      claudeTarget: { runtime: 'wsl', wslDistro: 'Ubuntu' }
    })
    const rows = buildAccountUsageRows({
      ...base,
      claude: {
        ...base.claude,
        activeAccountId: 'a1',
        activeAccountIdsByRuntime: { host: 'a1', wsl: { Ubuntu: 'a2' } }
      }
    })

    expect(rows.filter((row) => row.agent === 'claude')).toEqual([
      expect.objectContaining({
        accountId: 'a1',
        active: true,
        status: 'unavailable',
        error: 'Selected on another runtime; Orca reads usage for the WSL Ubuntu selection only.',
        windows: []
      }),
      expect.objectContaining({ accountId: 'a2', active: true, status: 'ok' })
    ])
  })

  it('lists windows in the Usage popover order, with a stable kind per window', () => {
    const pool = { windowMinutes: 10080, resetsAt: null, resetDescription: null }
    const rows = buildAccountUsageRows(
      snapshot({
        claude: limits('claude', {
          session: SESSION,
          fableWeekly: { ...pool, usedPercent: 5 }
        }),
        cursor: limits('cursor', {
          weekly: { ...pool, usedPercent: 12 },
          monthly: {
            usedPercent: 40,
            windowMinutes: 43200,
            resetsAt: null,
            resetDescription: null
          },
          buckets: [{ ...pool, name: 'Pro', usedPercent: 12 }]
        })
      })
    )

    const windows = (agent: string) =>
      rows
        .find((entry) => entry.agent === agent && entry.active)
        ?.windows.map(({ kind, name }) => `${kind}:${name}`)
    expect(windows('claude')).toEqual(['session:5h', 'fableWeekly:fable 7d'])
    // The weekly rollup repeats the Pro pool, so it is dropped, as in the popover.
    expect(windows('cursor')).toEqual(['bucket:Pro', 'plan:plan'])
  })

  it('labels renamed accounts, needs-sign-in accounts and the System default login', () => {
    const base = snapshot({ claude: limits('claude', { session: SESSION }) })
    const [work, home] = base.claude.accounts
    const rows = buildAccountUsageRows({
      ...base,
      claude: {
        accounts: [
          { ...work, displayName: 'Work' },
          { ...home, needsSignIn: true }
        ],
        activeAccountId: null,
        systemDefaultEmail: 'me@example.com'
      }
    })

    expect(rows.filter((row) => row.agent === 'claude')).toEqual([
      expect.objectContaining({
        accountId: null,
        label: 'System default',
        email: 'me@example.com'
      }),
      expect.objectContaining({
        accountId: 'a1',
        label: 'Work (work@example.com)',
        email: 'work@example.com'
      }),
      expect.objectContaining({
        accountId: 'a2',
        status: 'unavailable',
        error: 'Sign in again in Orca Settings > AI Provider Accounts.'
      })
    ])
  })

  it('tells apart one email signed into two Claude organizations', () => {
    const base = snapshot({ claude: limits('claude', { session: SESSION }) })
    const [work] = base.claude.accounts
    const rows = buildAccountUsageRows({
      ...base,
      claude: {
        accounts: [
          { ...work, organizationName: 'Acme' },
          { ...work, id: 'a3', organizationName: 'Personal' }
        ],
        activeAccountId: 'a1'
      }
    })

    expect(rows.map((row) => row.label)).toEqual([
      'work@example.com · Acme',
      'work@example.com · Personal'
    ])
  })

  it('reports every single-account provider in the host snapshot, Muse included', () => {
    const rows = buildAccountUsageRows(
      snapshot({ muse: limits('muse', { status: 'unavailable', error: 'Not signed in to Muse' }) })
    )

    const muse = rows.filter((row) => row.agent === 'muse')
    expect(formatAccountUsage(muse, NOW)).toBe('No usage\n  Muse: Not signed in to Muse')
  })

  it('shows no windows for a selected account that needs sign-in, as the app does', () => {
    const base = snapshot({ claude: limits('claude', { session: SESSION }) })
    const [work, home] = base.claude.accounts
    const rows = buildAccountUsageRows({
      ...base,
      claude: { accounts: [{ ...work, needsSignIn: true }, home], activeAccountId: 'a1' }
    })

    expect(rows.find((row) => row.accountId === 'a1')).toEqual(
      expect.objectContaining({
        active: true,
        status: 'unavailable',
        error: 'Sign in again in Orca Settings > AI Provider Accounts.',
        windows: [],
        updatedAt: null
      })
    )
  })

  it('names the Codex System default login when the host reports it', () => {
    const codex = limits('codex', { session: SESSION })
    const reported = buildAccountUsageRows({
      ...snapshot({ codex }),
      codex: {
        accounts: [],
        activeAccountId: null,
        systemDefault: {
          hasAuth: true,
          authKind: 'oauth',
          email: 'me@example.com',
          providerAccountId: null,
          workspaceLabel: null
        }
      }
    })
    const older = buildAccountUsageRows(snapshot({ codex }))

    expect(reported.find((row) => row.agent === 'codex')?.email).toBe('me@example.com')
    expect(older.find((row) => row.agent === 'codex')).toEqual(
      expect.objectContaining({ label: 'System default', email: null, status: 'ok' })
    )
  })

  it('reads a snapshot from an older host that predates Muse and the extra window fields', () => {
    const older = snapshot({ claude: limits('claude', { session: SESSION }) })
    // An older host's RPC result has no `muse` key at all, not a null one.
    Reflect.deleteProperty(older.rateLimits, 'muse')
    const rows = buildAccountUsageRows(older)

    expect(rows.some((row) => row.agent === 'muse')).toBe(false)
    expect(rows.find((row) => row.accountId === 'a1')?.windows.map((w) => w.kind)).toEqual([
      'session'
    ])
  })

  it('does not tell a selected account to rerun --fresh after a fresh read', () => {
    const rows = buildAccountUsageRows(snapshot({}), { fresh: true })

    expect(rows.find((row) => row.accountId === 'a1')?.error).toBe(
      'No usage read yet: the host has not read this account, or the read failed. Try again shortly.'
    )
  })

  it('does not put the host System default email on a WSL target reading', () => {
    const base = snapshot({
      claude: limits('claude', { session: SESSION }),
      claudeTarget: { runtime: 'wsl', wslDistro: 'Ubuntu' }
    })
    const claude = { ...base.claude, activeAccountId: null, systemDefaultEmail: 'me@example.com' }
    const rows = buildAccountUsageRows({ ...base, claude })

    expect(rows.find((row) => row.agent === 'claude' && row.accountId === null)).toEqual(
      expect.objectContaining({ label: 'System default', email: null, status: 'ok' })
    )
  })
})
