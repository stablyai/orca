import { describe, expect, it } from 'vitest'
import { decodeAccountsSnapshot, type ProviderRateLimits } from '../../accounts/accounts-snapshot'
import { resolveUsageWindowRows } from '../../accounts/usage/usage-window-rows'
import type { Translate } from '../../i18n/mobile-i18n'
import {
  hasPercentageUsageMeter,
  selectHomeUsageCards,
  selectHomeUsageSections,
  type HomeUsageSection
} from './home-usage-cards'

const identityTranslate: Translate = (_key, fallback) => fallback ?? ''

function claudeReading(usedPercent: number, readingAccount?: unknown) {
  return {
    provider: 'claude',
    session: { usedPercent, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: 1,
    error: null,
    status: 'ok',
    ...(readingAccount ? { usageMetadata: { readingAccount } } : {})
  }
}

const ACCOUNTS = [
  { id: 'a', email: 'a@example.com' },
  { id: 'b', email: 'b@example.com', managedAuthRuntime: 'wsl', wslDistro: 'Ubuntu' }
]

function snapshot(
  active: unknown,
  activeAccountId: string | null = 'a',
  {
    accounts = ACCOUNTS,
    inactive = [],
    extraRateLimits = {}
  }: {
    accounts?: unknown[]
    inactive?: unknown[]
    extraRateLimits?: Record<string, unknown>
  } = {}
) {
  return decodeAccountsSnapshot({
    claude: { accounts, activeAccountId },
    codex: { accounts: [], activeAccountId: null },
    rateLimits: {
      claude: active,
      codex: null,
      inactiveClaudeAccounts: inactive,
      inactiveCodexAccounts: [],
      ...extraRateLimits
    }
  })
}

const sessionOf = (cards: ReturnType<typeof selectHomeUsageCards>, accountId: string | null) =>
  cards.find((card) => card.accountId === accountId)?.limits?.session?.usedPercent ?? null

describe('hasPercentageUsageMeter', () => {
  function sections(
    limits: ProviderRateLimits | null,
    { managed = true, metered = true } = {}
  ): HomeUsageSection[] {
    return [
      {
        id: managed ? 'claude' : 'other',
        updatedAt: null,
        cards: [
          {
            provider: limits?.provider ?? 'claude',
            key: 'account',
            accountId: managed ? 'account' : null,
            email: null,
            subtitle: null,
            managedProvider: managed,
            active: true,
            limits,
            fetching: false,
            updatedAt: null,
            metered
          }
        ]
      }
    ]
  }

  const window = {
    usedPercent: 0,
    windowMinutes: 300,
    resetsAt: null,
    resetDescription: null
  }
  const empty: ProviderRateLimits = {
    provider: 'claude',
    session: null,
    weekly: null,
    updatedAt: 1,
    error: null,
    status: 'ok'
  }

  it('requires a real window even when a saved managed account has placeholder meters', () => {
    expect(hasPercentageUsageMeter([])).toBe(false)
    expect(hasPercentageUsageMeter([{ id: 'claude', updatedAt: null, cards: [] }])).toBe(false)
    expect(hasPercentageUsageMeter(sections(null))).toBe(false)
    expect(hasPercentageUsageMeter(sections(empty))).toBe(false)
    expect(hasPercentageUsageMeter(sections({ ...empty, provider: 'codex' }))).toBe(false)
    expect(hasPercentageUsageMeter(sections({ ...empty, session: window }))).toBe(true)
    expect(
      hasPercentageUsageMeter(
        sections({ ...empty, provider: 'codex', weekly: { ...window, usedPercent: 100 } })
      )
    ).toBe(true)
    expect(
      hasPercentageUsageMeter(sections({ ...empty, session: window }, { metered: false }))
    ).toBe(false)
  })

  it('recognizes other providers and every rendered percentage window kind', () => {
    expect(
      hasPercentageUsageMeter(
        sections(
          { ...empty, provider: 'antigravity', buckets: [{ ...window, name: 'claude-sonnet' }] },
          { managed: false }
        )
      )
    ).toBe(true)
    expect(
      hasPercentageUsageMeter(
        sections({ ...empty, provider: 'grok', monthly: window }, { managed: false })
      )
    ).toBe(true)
    expect(hasPercentageUsageMeter(sections({ ...empty, fableWeekly: window }))).toBe(true)
    expect(
      hasPercentageUsageMeter([
        ...sections(null),
        ...sections({ ...empty, provider: 'grok', weekly: window }, { managed: false })
      ])
    ).toBe(true)
  })

  it('excludes error-only, prepaid-balance-only and spend-only readings', () => {
    const spendOnly: ProviderRateLimits = {
      ...empty,
      extraUsage: {
        unit: 'currency',
        enabled: true,
        disabledReason: null,
        balance: null,
        currencyCode: 'USD',
        spent: 42,
        spendLimit: null,
        spentPercent: null,
        resetsAt: null
      }
    }
    expect(hasPercentageUsageMeter(sections(spendOnly))).toBe(false)
    expect(hasPercentageUsageMeter(sections(spendOnly, { managed: false }))).toBe(false)
    expect(hasPercentageUsageMeter(sections({ ...spendOnly, session: window }))).toBe(true)
    expect(
      hasPercentageUsageMeter(
        sections(
          { ...empty, provider: 'grok', status: 'error', error: 'Unavailable' },
          {
            managed: false
          }
        )
      )
    ).toBe(false)
    expect(
      hasPercentageUsageMeter(
        sections(
          {
            ...empty,
            provider: 'deepseek',
            prepaidBalance: {
              available: true,
              entries: [{ currencyCode: 'USD', total: 12.5, granted: 0, toppedUp: 12.5 }]
            }
          },
          { managed: false }
        )
      )
    ).toBe(false)
  })
})

describe('selectHomeUsageCards', () => {
  it('shows an older host’s cached System default usage alongside saved accounts', () => {
    const cards = selectHomeUsageCards(
      snapshot(claudeReading(60), 'a', {
        inactive: [
          {
            accountId: 'claude-system-default',
            rateLimits: claudeReading(12),
            updatedAt: 1,
            isFetching: false
          }
        ]
      }),
      'claude'
    )

    expect(sessionOf(cards, null)).toBe(12)
    expect(sessionOf(cards, 'a')).toBeNull()
  })

  it('shows an older host’s live Claude usage when its provenance names System default', () => {
    const cards = selectHomeUsageCards(
      snapshot({ ...claudeReading(24), usageMetadata: { authProvenance: 'system' } }, null),
      'claude'
    )

    expect(sessionOf(cards, null)).toBe(24)
  })

  it('uses newer System default usage when a saved Claude account shares that login', () => {
    const cards = selectHomeUsageCards(
      snapshot(
        { ...claudeReading(24), updatedAt: 2, usageMetadata: { authProvenance: 'system' } },
        'a',
        {
          inactive: [
            {
              accountId: 'claude-system-default',
              rateLimits: claudeReading(12),
              updatedAt: 1,
              isFetching: false
            }
          ]
        }
      ),
      'claude'
    )

    expect(sessionOf(cards, null)).toBe(24)
    expect(sessionOf(cards, 'a')).toBeNull()
  })

  it('keeps a snapshot with a malformed account stamp, attributing nothing', () => {
    const cards = selectHomeUsageCards(
      snapshot(claudeReading(60, { accountId: 'a', runtime: 'moon' })),
      'claude'
    )

    expect(sessionOf(cards, 'a')).toBeNull()
  })
})

describe('selectHomeUsageSections', () => {
  it('automatically includes every other provider with quota or error, including future providers, while skipping unavailable and empty fetching slots', () => {
    const snap = snapshot(null, null, {
      accounts: [],
      extraRateLimits: {
        grok: {
          provider: 'grok',
          session: null,
          weekly: {
            usedPercent: 37,
            windowMinutes: 10_080,
            resetsAt: 1_800_000_000_000,
            resetDescription: null
          },
          updatedAt: 5_000,
          error: null,
          status: 'ok'
        },
        cursor: {
          provider: 'cursor',
          session: null,
          weekly: null,
          monthly: {
            usedPercent: 22,
            windowMinutes: 43_200,
            resetsAt: 1_800_000_000_000,
            resetDescription: null
          },
          buckets: [
            {
              name: 'Auto',
              usedPercent: 18,
              windowMinutes: 43_200,
              resetsAt: null,
              resetDescription: null
            }
          ],
          updatedAt: 6_000,
          error: null,
          status: 'ok'
        },
        antigravity: {
          provider: 'antigravity',
          session: null,
          weekly: null,
          buckets: [
            {
              name: 'claude-sonnet',
              group: 'Claude and GPT models',
              usedPercent: 45,
              windowMinutes: 300,
              resetsAt: 1_800_000_000_000,
              resetDescription: null
            }
          ],
          updatedAt: 7_000,
          error: null,
          status: 'ok'
        },
        kimi: {
          provider: 'kimi',
          session: null,
          weekly: null,
          updatedAt: 8_000,
          error: 'Kimi session expired',
          status: 'error'
        },
        minimax: {
          provider: 'minimax',
          session: null,
          weekly: null,
          updatedAt: 0,
          error: null,
          status: 'unavailable'
        },
        zcode: {
          provider: 'zcode',
          session: null,
          weekly: null,
          updatedAt: 0,
          error: null,
          status: 'fetching'
        },
        futureProvider: {
          provider: 'future-agent',
          session: {
            usedPercent: 64,
            windowMinutes: 300,
            resetsAt: null,
            resetDescription: null
          },
          weekly: null,
          updatedAt: 9_000,
          error: null,
          status: 'ok'
        },
        // Duplicate provider id under another key must not create colliding cards.
        grokDuplicate: {
          provider: 'grok',
          session: null,
          weekly: {
            usedPercent: 99,
            windowMinutes: 10_080,
            resetsAt: null,
            resetDescription: null
          },
          updatedAt: 10_000,
          error: null,
          status: 'ok'
        }
      }
    })

    const sections = selectHomeUsageSections(snap)
    expect(sections.map((section) => section.id)).toEqual(['other'])
    const cards = sections[0]?.cards ?? []
    expect(cards.map((card) => card.provider)).toEqual([
      'grok',
      'cursor',
      'antigravity',
      'kimi',
      'future-agent'
    ])
    expect(cards[0]).toMatchObject({
      provider: 'grok',
      managedProvider: false,
      active: false,
      metered: true,
      updatedAt: 5_000
    })
    expect(cards[3]).toMatchObject({
      provider: 'kimi',
      metered: false,
      updatedAt: null
    })
  })

  it('resolves desktop-parity windows for Grok weekly/monthly, Cursor pools, Antigravity grouped pools, and ZCode MCP', () => {
    const snap = snapshot(null, null, {
      accounts: [],
      extraRateLimits: {
        grok: {
          provider: 'grok',
          session: null,
          weekly: null,
          monthly: {
            usedPercent: 52,
            windowMinutes: 43_200,
            resetsAt: 1_800_000_000_000,
            resetDescription: null
          },
          updatedAt: 5_000,
          error: 'Temporary refresh failure',
          status: 'error'
        },
        zcode: {
          provider: 'zcode',
          session: { usedPercent: 10, windowMinutes: 300, resetsAt: null, resetDescription: null },
          weekly: {
            usedPercent: 25,
            windowMinutes: 10_080,
            resetsAt: null,
            resetDescription: null
          },
          monthly: { usedPercent: 40, windowMinutes: 0, resetsAt: null, resetDescription: null },
          updatedAt: 5_000,
          error: null,
          status: 'ok'
        },
        antigravity: {
          provider: 'antigravity',
          session: null,
          weekly: null,
          buckets: [
            {
              name: 'claude-sonnet',
              group: 'Claude and GPT models',
              usedPercent: 45,
              windowMinutes: 300,
              resetsAt: null,
              resetDescription: null
            }
          ],
          updatedAt: 5_000,
          error: null,
          status: 'ok'
        }
      }
    })

    const cards = selectHomeUsageSections(snap)[0]?.cards ?? []
    expect(
      resolveUsageWindowRows(cards[0]?.limits ?? null, identityTranslate).map((r) => ({
        label: r.label,
        usedPercent: r.window?.usedPercent,
        wide: r.wide
      }))
    ).toEqual([{ label: '30d', usedPercent: 52, wide: false }])

    expect(
      resolveUsageWindowRows(cards[1]?.limits ?? null, identityTranslate).map((r) => r.label)
    ).toEqual(['5h', '7d', 'MCP'])

    expect(
      resolveUsageWindowRows(cards[2]?.limits ?? null, identityTranslate).map((r) => ({
        label: r.label,
        wide: r.wide
      }))
    ).toEqual([{ label: 'Claude/GPT · 5h', wide: true }])
  })

  it('includes a signed-in Grok Build 2.0 unsupported-usage notice as an unmetered card', () => {
    const snap = snapshot(null, null, {
      accounts: [],
      extraRateLimits: {
        grok: {
          provider: 'grok',
          session: null,
          weekly: null,
          updatedAt: 5_000,
          error: 'Grok usage is not available yet for Grok Build 2.0 sign-ins',
          status: 'unavailable',
          usageMetadata: { unsupportedUsage: true }
        },
        kimi: {
          provider: 'kimi',
          session: null,
          weekly: null,
          updatedAt: 5_000,
          error: 'Not signed in to Kimi Code',
          status: 'unavailable'
        }
      }
    })

    const sections = selectHomeUsageSections(snap)
    expect(sections).toHaveLength(1)
    expect(sections[0]?.id).toBe('other')
    expect(sections[0]?.cards).toHaveLength(1)
    expect(sections[0]?.cards[0]).toMatchObject({
      provider: 'grok',
      managedProvider: false,
      metered: false,
      updatedAt: null
    })
  })
})
