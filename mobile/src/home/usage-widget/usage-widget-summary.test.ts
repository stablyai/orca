import { describe, expect, it } from 'vitest'
import { decodeAccountsSnapshot } from '../../accounts/accounts-snapshot'
import type { Translate } from '../../i18n/mobile-i18n'
import { buildUsageWidgetSummary, parseUsageWidgetSummary } from './usage-widget-summary'

const t: Translate = (_key, fallback) => fallback
const WEEK = 10_080

const window = (usedPercent: number, windowMinutes: number, resetsAt: number) => ({
  usedPercent,
  windowMinutes,
  resetsAt,
  resetDescription: null
})

const studioSnapshot = decodeAccountsSnapshot({
  claude: {
    accounts: [{ id: 'work', email: 'me@example.com', organizationName: 'Acme' }],
    activeAccountId: 'work'
  },
  codex: { accounts: [], activeAccountId: null },
  rateLimits: {
    claude: {
      provider: 'claude',
      session: window(42, 300, 5000),
      weekly: window(68, WEEK, 9000),
      fableWeekly: window(89, WEEK, 9000),
      usageMetadata: { readingAccount: { accountId: 'work', runtime: 'host', wslDistro: null } },
      updatedAt: 1000,
      error: null,
      status: 'ok'
    },
    codex: null,
    // The weekly rollup repeats its one weekly pool, so only the pool is listed.
    antigravity: {
      provider: 'antigravity',
      session: null,
      weekly: window(30, WEEK, 8000),
      buckets: [
        {
          name: 'gemini-pro',
          group: 'Gemini Pro models',
          accountEmail: 'pool@example.com',
          ...window(30, WEEK, 8000)
        }
      ],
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
  windows: [
    {
      key: 'session:0',
      kind: 'session' as const,
      label: '5h',
      usedPercent: 10,
      windowMinutes: 300,
      resetsAt: null
    }
  ]
}

describe('buildUsageWidgetSummary', () => {
  it('keeps every limit the Usage tab shows and an offline desktop’s last usage, drops unpaired desktops, and stores no account identity', () => {
    const summary = buildUsageWidgetSummary({
      hosts: [
        { id: 'studio', name: 'Studio' },
        { id: 'laptop', name: 'Laptop' }
      ],
      liveSnapshots: { studio: studioSnapshot },
      previous: {
        version: 2,
        hosts: [
          {
            id: 'laptop',
            name: 'Old name',
            online: true,
            snapshotAt: 900,
            providers: [laptopCodex]
          },
          { id: 'gone', name: 'Gone', online: true, snapshotAt: 900, providers: [laptopCodex] }
        ]
      },
      t
    })

    expect(summary).toEqual({
      version: 2,
      hosts: [
        {
          id: 'studio',
          name: 'Studio',
          online: true,
          snapshotAt: 1100,
          providers: [
            {
              provider: 'claude',
              updatedAt: 1000,
              windows: [
                {
                  key: 'session:0',
                  kind: 'session',
                  label: '5h',
                  usedPercent: 42,
                  windowMinutes: 300,
                  resetsAt: 5000
                },
                {
                  key: 'weekly:0',
                  kind: 'weekly',
                  label: '7d',
                  usedPercent: 68,
                  windowMinutes: WEEK,
                  resetsAt: 9000
                },
                {
                  key: 'fableWeekly:0',
                  kind: 'fableWeekly',
                  label: 'Fable',
                  usedPercent: 89,
                  windowMinutes: WEEK,
                  resetsAt: 9000
                }
              ]
            },
            {
              provider: 'antigravity',
              updatedAt: 1100,
              windows: [
                {
                  key: 'bucket:gemini-pro:0',
                  kind: 'bucket',
                  label: 'Gemini Pro · 7d',
                  usedPercent: 30,
                  windowMinutes: WEEK,
                  resetsAt: 8000
                }
              ]
            }
          ]
        },
        { id: 'laptop', name: 'Laptop', online: false, snapshotAt: 900, providers: [laptopCodex] }
      ]
    })
  })
})

describe('parseUsageWidgetSummary', () => {
  it('reads what the first widget build stored as offline windows, and nothing unreadable', () => {
    const legacy = JSON.stringify({
      hosts: [
        {
          id: 'laptop',
          name: 'Laptop',
          providers: [
            {
              provider: 'codex',
              updatedAt: 900,
              session: { usedPercent: 10, resetsAt: null },
              weekly: null
            }
          ]
        }
      ]
    })
    expect(parseUsageWidgetSummary(legacy, t)).toEqual({
      version: 2,
      hosts: [
        { id: 'laptop', name: 'Laptop', online: false, snapshotAt: 900, providers: [laptopCodex] }
      ]
    })
    expect(parseUsageWidgetSummary('{"hosts":[{"id":1}]}', t)).toBeNull()
    expect(parseUsageWidgetSummary('not json', t)).toBeNull()
  })
})
