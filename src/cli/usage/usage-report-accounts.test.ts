import { describe, expect, it } from 'vitest'
import { ignoresRemoteSelection } from '../dispatch/remote-selection-scope'
import { formatUsageReport } from './usage-format'
import { buildUsageReport } from './usage-report'
import { limits, NOW, state } from './usage-report-fixtures'

describe('usage report accounts', () => {
  it('names the saved account a failed first read tried', () => {
    const report = buildUsageReport(
      state({
        codex: limits('codex', {
          status: 'error',
          error: 'Sign in again',
          session: null,
          weekly: null,
          usageMetadata: {
            attemptedAccount: { accountId: 'saved-1', runtime: 'host', wslDistro: null }
          }
        })
      }),
      NOW
    )
    expect(report.providers[0]).toMatchObject({ accountId: 'saved-1', active: true })
  })

  it('lists saved accounts the host never read instead of dropping them', () => {
    const saved = (ids: string[]) => ids.map((id) => ({ id }))
    const report = buildUsageReport(
      state({
        claude: limits('claude', {
          usageMetadata: {
            readingAccount: { accountId: 'c-active', runtime: 'host', wslDistro: null }
          }
        }),
        // The host lists only accounts with a reading or a read in flight.
        inactiveClaudeAccounts: [
          { accountId: 'c-fetching', rateLimits: null, updatedAt: 0, isFetching: true }
        ],
        antigravityAccounts: [
          { accountId: 'g1', email: null, active: false, rateLimits: null },
          { accountId: 'g2', email: null, active: false, rateLimits: null }
        ],
        inactiveAntigravityReads: [{ accountId: 'g1', status: 'sign-in-hold' }]
      }),
      NOW,
      {
        claude: {
          accounts: saved(['c-active', 'c-fetching', 'c-cold', 'c-wsl']),
          activeAccountId: 'c-active',
          activeAccountIdsByRuntime: { host: 'c-active', wsl: { Ubuntu: 'c-wsl' } }
        },
        // A cold host starts no Codex reads before the reply, so none are listed.
        codex: { accounts: saved(['x-cold']), activeAccountId: null }
      }
    )
    expect(
      report.providers.map((entry) => [
        entry.provider,
        entry.accountId,
        entry.active,
        entry.status,
        entry.error,
        entry.windows.length
      ])
    ).toEqual([
      ['claude', 'c-active', true, 'ok', null, 2],
      ['claude', 'c-fetching', false, 'fetching', null, 0],
      ['claude', 'c-cold', false, 'unread', null, 0],
      // The host never reads an account selected in WSL, so it has no reading here.
      [
        'claude',
        'c-wsl',
        false,
        'unread',
        "Selected in WSL Ubuntu, which this reading doesn't cover",
        0
      ],
      ['codex', 'x-cold', false, 'unread', null, 0],
      ['antigravity', 'g1', false, 'unread', 'Sign in to this account again to read its usage', 0],
      ['antigravity', 'g2', false, 'unread', null, 0]
    ])
    expect(formatUsageReport(report)).toContain('Codex (account x-cold)\n  No usage reading.')
  })

  it('tells the account Orca launches with apart from the live Antigravity login', () => {
    const report = buildUsageReport(
      state({
        antigravity: limits('antigravity', {
          usageMetadata: { account: { id: 'live', email: null } }
        }),
        antigravityAccounts: [
          { accountId: 'live', email: null, active: true, selected: false, rateLimits: null },
          {
            accountId: 'chosen',
            email: null,
            active: false,
            selected: true,
            rateLimits: limits('antigravity')
          }
        ]
      }),
      NOW
    )
    expect(
      report.providers.map((entry) => [entry.accountId, entry.active, entry.selected])
    ).toEqual([
      ['live', true, false],
      ['chosen', false, true]
    ])
    expect(formatUsageReport(report)).toContain(
      'Antigravity (account chosen, selected for launches)'
    )
  })

  it('leaves selection unknown when the live Antigravity reading names no account', () => {
    const report = buildUsageReport(
      state({
        antigravity: limits('antigravity'),
        antigravityAccounts: [
          { accountId: 'chosen', email: null, active: false, selected: true, rateLimits: null }
        ]
      }),
      NOW
    )
    expect(report.providers[0]).toMatchObject({ accountId: null, active: true, selected: null })
    expect(formatUsageReport(report)).toContain('Antigravity (active)')
  })

  it('leaves selection unknown for other providers and older hosts', () => {
    const report = buildUsageReport(state({ antigravity: limits('antigravity') }), NOW)
    expect(report.providers[0]?.selected).toBeNull()
  })

  it('keeps the selected account while its first reading is in flight', () => {
    const fetching = { status: 'fetching' as const, session: null, weekly: null }
    const report = buildUsageReport(
      state({
        claude: limits('claude', fetching),
        codex: limits('codex', fetching),
        antigravity: limits('antigravity', fetching),
        antigravityAccounts: [
          { accountId: 'g-live', email: null, active: true, selected: true, rateLimits: null }
        ]
      }),
      NOW,
      {
        claude: { accounts: [{ id: 'c-sel' }, { id: 'c-other' }], activeAccountId: 'c-sel' },
        // No saved selection: the provider's own sign-in, which isn't proven set up yet.
        codex: { accounts: [{ id: 'x-other' }], activeAccountId: null }
      }
    )
    expect(
      report.providers.map((entry) => [
        entry.provider,
        entry.accountId,
        entry.active,
        entry.selected,
        entry.status
      ])
    ).toEqual([
      ['claude', 'c-sel', true, null, 'fetching'],
      ['claude', 'c-other', false, null, 'unread'],
      ['codex', 'x-other', false, null, 'unread'],
      ['antigravity', 'g-live', true, true, 'fetching']
    ])
  })

  it('resolves a WSL selection by the provider rules before the first reading names one', () => {
    const rows = (
      target: { runtime: 'wsl'; wslDistro: string | null },
      wsl: Record<string, string>,
      key: 'claude' | 'codex' = 'claude'
    ) => {
      const accounts = [...new Set(Object.values(wsl))].map((id) => ({ id }))
      const selection = {
        accounts,
        activeAccountId: null,
        activeAccountIdsByRuntime: { host: null, wsl }
      }
      return buildUsageReport(state({ claudeTarget: target, codexTarget: target }), NOW, {
        [key]: selection
      }).providers.map((entry) => [entry.accountId, entry.active, entry.error])
    }
    // Both providers match distro aliases case-insensitively.
    for (const key of ['claude', 'codex'] as const) {
      expect(rows({ runtime: 'wsl', wslDistro: 'ubuntu' }, { Ubuntu: 'saved-1' }, key)).toEqual([
        ['saved-1', true, null]
      ])
      // The exact spelling wins over an alias.
      expect(
        rows({ runtime: 'wsl', wslDistro: 'ubuntu' }, { Ubuntu: 'a', ubuntu: 'b' }, key)
      ).toEqual([
        ['b', true, null],
        ['a', false, null]
      ])
      // Ambiguous aliases select nothing, and neither account counts as selected elsewhere.
      expect(
        rows({ runtime: 'wsl', wslDistro: 'UBUNTU' }, { Ubuntu: 'a', ubuntu: 'b' }, key)
      ).toEqual([
        ['a', false, null],
        ['b', false, null]
      ])
    }
    // The host reads a null distro when the only selection sits under `__default__`.
    for (const key of ['claude', 'codex'] as const) {
      expect(rows({ runtime: 'wsl', wslDistro: null }, { __default__: 'd-1' }, key)).toEqual([
        ['d-1', true, null]
      ])
    }
  })

  it('names the selected account when its WSL home is missing and the reading names none', () => {
    const report = buildUsageReport(
      state({
        codex: limits('codex', {
          session: null,
          weekly: null,
          status: 'error',
          error: 'WSL Codex home unavailable for Ubuntu'
        }),
        codexTarget: { runtime: 'wsl', wslDistro: 'Ubuntu' }
      }),
      NOW,
      {
        codex: {
          accounts: [{ id: 'saved-1' }, { id: 'saved-2' }],
          activeAccountId: null,
          activeAccountIdsByRuntime: { host: null, wsl: { Ubuntu: 'saved-2' } }
        }
      }
    )
    expect(
      report.providers.map(({ accountId, active, status, error }) => ({
        accountId,
        active,
        status,
        error
      }))
    ).toEqual([
      {
        accountId: 'saved-2',
        active: true,
        status: 'error',
        error: 'WSL Codex home unavailable for Ubuntu'
      },
      { accountId: 'saved-1', active: false, status: 'unread', error: null }
    ])
  })

  it('lists the active Codex account once when a WSL target names no distro', () => {
    const report = buildUsageReport(
      state({
        codexTarget: { runtime: 'wsl', wslDistro: null },
        codex: limits('codex', {
          usageMetadata: {
            readingAccount: { accountId: 'saved-1', runtime: 'wsl', wslDistro: null }
          }
        }),
        // For that target the host leaves no account out of this list.
        inactiveCodexAccounts: ['saved-1', 'saved-2'].map((accountId) => ({
          accountId,
          rateLimits: limits('codex'),
          updatedAt: NOW,
          isFetching: false
        }))
      }),
      NOW
    )
    expect(report.providers.map((entry) => [entry.accountId, entry.active])).toEqual([
      ['saved-1', true],
      ['saved-2', false]
    ])
  })

  it('hides the cached roster reading while the live Antigravity account is unconfirmed', () => {
    // During a switch the roster can still mark the outgoing account active with its old reading.
    const report = buildUsageReport(
      state({
        antigravityAccounts: [
          {
            accountId: 'outgoing',
            email: null,
            active: true,
            selected: true,
            rateLimits: limits('antigravity')
          }
        ]
      }),
      NOW
    )
    expect(report.providers).toMatchObject([
      { accountId: 'outgoing', active: true, selected: true, status: 'unread', windows: [] }
    ])
  })

  it('marks inactive Antigravity accounts unselected when the roster names the selection', () => {
    const roster = (selected: boolean | undefined) => [
      { accountId: 'chosen', email: null, active: false, selected, rateLimits: null },
      // The host sets `selected` only on the selected account.
      { accountId: 'other', email: null, active: false, rateLimits: limits('antigravity') }
    ]
    const selectedOf = (selected: boolean | undefined) =>
      buildUsageReport(state({ antigravityAccounts: roster(selected) }), NOW).providers.map(
        (entry) => [entry.accountId, entry.selected]
      )
    expect(selectedOf(true)).toEqual([
      ['chosen', true],
      ['other', false]
    ])
    expect(selectedOf(undefined)).toEqual([
      ['chosen', null],
      ['other', null]
    ])
  })

  it('stays on this host when a remote host is selected in the environment', () => {
    expect(ignoresRemoteSelection(['usage'])).toBe(true)
  })
})
