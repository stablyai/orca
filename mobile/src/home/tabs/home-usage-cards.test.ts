import { describe, expect, it } from 'vitest'
import { decodeAccountsSnapshot } from '../../accounts/accounts-snapshot'
import { selectHomeUsageCards } from './home-usage-cards'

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
  { accounts = ACCOUNTS, inactive = [] }: { accounts?: unknown[]; inactive?: unknown[] } = {}
) {
  return decodeAccountsSnapshot({
    claude: { accounts, activeAccountId },
    codex: { accounts: [], activeAccountId: null },
    rateLimits: {
      claude: active,
      codex: null,
      inactiveClaudeAccounts: inactive,
      inactiveCodexAccounts: []
    }
  })
}

const sessionOf = (cards: ReturnType<typeof selectHomeUsageCards>, accountId: string | null) =>
  cards.find((card) => card.accountId === accountId)?.limits?.session?.usedPercent ?? null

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
