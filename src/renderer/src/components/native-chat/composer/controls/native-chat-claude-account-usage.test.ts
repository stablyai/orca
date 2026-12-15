import { describe, expect, it } from 'vitest'
import { createEmptyRateLimitState } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type {
  ProviderRateLimits,
  UsageReadingAccount
} from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { claudeChatAccountUsage } from './native-chat-claude-account-usage'

const NOW = 1_000_000_000

function reading(usedPercent: number, account: UsageReadingAccount): ProviderRateLimits {
  return {
    provider: 'claude',
    status: 'ok',
    error: null,
    updatedAt: NOW,
    session: { usedPercent, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    usageMetadata: { readingAccount: account }
  }
}

const host = (accountId: string | null): UsageReadingAccount => ({
  accountId,
  runtime: 'host',
  wslDistro: null
})

describe('claudeChatAccountUsage', () => {
  it("never shows one account's or runtime's reading under another account", () => {
    const settings = { activeClaudeManagedAccountId: 'work' }
    const state = createEmptyRateLimitState({
      // The live meter names "personal" although "work" is selected (a switch mid-read).
      claude: reading(40, host('personal')),
      inactiveClaudeAccounts: [
        {
          accountId: 'other',
          rateLimits: reading(70, host('personal')),
          updatedAt: NOW,
          isFetching: false
        }
      ]
    })
    expect(claudeChatAccountUsage(state, settings, 'work', NOW).kind).toBe('not-read')
    expect(claudeChatAccountUsage(state, settings, 'other', NOW).kind).toBe('not-read')

    const wsl = createEmptyRateLimitState({
      claude: reading(40, { accountId: 'work', runtime: 'wsl', wslDistro: 'Ubuntu' }),
      claudeTarget: { runtime: 'wsl', wslDistro: 'Ubuntu' }
    })
    expect(claudeChatAccountUsage(wsl, settings, 'work', NOW).kind).toBe('not-read')

    // A live reading that names no account may be System default's.
    const unnamed = createEmptyRateLimitState({
      claude: { ...reading(40, host('work')), usageMetadata: undefined }
    })
    expect(claudeChatAccountUsage(unnamed, settings, 'work', NOW).kind).toBe('not-read')

    const own = createEmptyRateLimitState({ claude: reading(100, host('work')) })
    expect(claudeChatAccountUsage(own, settings, 'work', NOW)).toMatchObject({
      kind: 'windows',
      limited: true,
      stale: false
    })
  })

  it('stops flagging a spent window once it resets', () => {
    const settings = { activeClaudeManagedAccountId: 'work' }
    const spentWeekly = reading(10, host('work'))
    spentWeekly.weekly = {
      usedPercent: 100,
      windowMinutes: 10080,
      resetsAt: NOW,
      resetDescription: null
    }
    const state = createEmptyRateLimitState({ claude: spentWeekly })
    expect(claudeChatAccountUsage(state, settings, 'work', NOW - 1)).toMatchObject({
      limited: true
    })
    expect(claudeChatAccountUsage(state, settings, 'work', NOW)).toMatchObject({ limited: false })
  })
})
