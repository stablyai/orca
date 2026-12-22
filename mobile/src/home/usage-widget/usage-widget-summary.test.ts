import { describe, expect, it } from 'vitest'
import { decodeAccountsSnapshot } from '../../accounts/accounts-snapshot'
import { buildUsageWidgetSummary } from './usage-widget-summary'

const studioSnapshot = decodeAccountsSnapshot({
  claude: {
    accounts: [{ id: 'work', email: 'me@example.com', organizationName: 'Acme' }],
    activeAccountId: 'work'
  },
  codex: { accounts: [], activeAccountId: null },
  rateLimits: {
    claude: {
      provider: 'claude',
      session: { usedPercent: 42, windowMinutes: 300, resetsAt: 5000, resetDescription: null },
      weekly: null,
      updatedAt: 1000,
      error: null,
      status: 'ok'
    },
    codex: null,
    grok: {
      provider: 'grok',
      session: null,
      weekly: { usedPercent: 64, windowMinutes: 10080, resetsAt: 9000, resetDescription: null },
      updatedAt: 1100,
      error: null,
      status: 'ok'
    },
    gemini: {
      provider: 'gemini',
      session: null,
      weekly: null,
      updatedAt: 1100,
      error: null,
      status: 'idle'
    },
    inactiveClaudeAccounts: [],
    inactiveCodexAccounts: []
  }
})

const laptopCodex = {
  provider: 'codex',
  updatedAt: 900,
  session: { usedPercent: 10, resetsAt: null },
  weekly: null
}

describe('buildUsageWidgetSummary', () => {
  it('keeps an offline desktop’s last usage, drops unpaired ones and providers without usage, and stores no account identity', () => {
    const summary = buildUsageWidgetSummary({
      hosts: [
        { id: 'studio', name: 'Studio' },
        { id: 'laptop', name: 'Laptop' }
      ],
      liveSnapshots: { studio: studioSnapshot },
      previous: {
        hosts: [
          { id: 'laptop', name: 'Laptop', providers: [laptopCodex] },
          { id: 'gone', name: 'Gone', providers: [laptopCodex] }
        ]
      },
      t: (_key, fallback) => fallback
    })

    expect(summary).toEqual({
      hosts: [
        {
          id: 'studio',
          name: 'Studio',
          providers: [
            {
              provider: 'claude',
              updatedAt: 1000,
              session: { usedPercent: 42, resetsAt: 5000 },
              weekly: null
            },
            {
              provider: 'grok',
              updatedAt: 1100,
              session: null,
              weekly: { usedPercent: 64, resetsAt: 9000 }
            }
          ]
        },
        { id: 'laptop', name: 'Laptop', providers: [laptopCodex] }
      ]
    })
  })
  it('gives each login its own numbers and a short label, and keeps every email out', () => {
    const reading = (usedPercent: number, updatedAt: number, accountId: string) => ({
      provider: 'claude',
      session: null,
      weekly: { usedPercent, windowMinutes: 10080, resetsAt: 9000, resetDescription: null },
      updatedAt,
      error: null,
      status: 'ok',
      usageMetadata: { readingAccount: { accountId, runtime: 'host', wslDistro: null } }
    })
    const summary = buildUsageWidgetSummary({
      hosts: [{ id: 'studio', name: 'Studio' }],
      liveSnapshots: {
        studio: decodeAccountsSnapshot({
          claude: {
            accounts: [
              { id: 'a', email: 'jordan@acme.example' },
              { id: 'b', email: 'jordan@home.example' },
              { id: 'c', email: 'jordan@hotel.example', displayName: 'jordan@hotel.example' },
              { id: 'd', email: 'jordan@side.example', displayName: 'Side project' }
            ],
            activeAccountId: 'b'
          },
          codex: { accounts: [], activeAccountId: null },
          rateLimits: {
            claude: reading(20, 1000, 'b'),
            codex: null,
            inactiveClaudeAccounts: [
              {
                accountId: 'a',
                rateLimits: {
                  ...reading(30, 700, 'a'),
                  fableWeekly: {
                    usedPercent: 95,
                    windowMinutes: 10080,
                    resetsAt: 8000,
                    resetDescription: null
                  }
                },
                updatedAt: 700,
                isFetching: false
              },
              {
                accountId: 'c',
                rateLimits: reading(40, 600, 'c'),
                updatedAt: 600,
                isFetching: false
              },
              {
                accountId: 'd',
                rateLimits: reading(50, 500, 'd'),
                updatedAt: 500,
                isFetching: false
              }
            ],
            inactiveCodexAccounts: []
          }
        })
      },
      previous: null,
      t: (_key, fallback) => fallback
    })

    expect(
      summary.hosts[0]?.providers.map((login) => [
        login.account?.label,
        login.account?.current,
        login.weekly?.usedPercent,
        login.other?.usedPercent,
        login.updatedAt
      ])
    ).toEqual([
      ['jor·h', true, 20, undefined, 1000],
      ['jor·a', false, 30, 95, 700],
      ['jor·h 2', false, 40, undefined, 600],
      ['Side project', false, 50, undefined, 500]
    ])
    expect(JSON.stringify(summary)).not.toMatch(/jordan|example/)
  })
})
