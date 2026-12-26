import { describe, expect, it, vi } from 'vitest'
import { getClaudeResetOffers } from '../../../../src/shared/agent-usage/rate-limits/claude-reset-grants'
import { decodeAccountsSnapshot } from '../accounts-snapshot'
import {
  decodeClaudeResetGrantResult,
  getActiveClaudeAccountUsage,
  isClaudeResetBlocked,
  requestClaudeResetGrant,
  resolveClaudeResetAttempt
} from './claude-reset-grant'

const NOW = 1_800_000_000_000

function makeSnapshot(overrides?: {
  activeAccountId?: string | null
  readingAccountId?: string | null
  claudeResetGrants?: unknown
  failureKind?: string
  status?: 'ok' | 'fetching' | 'error' | 'unavailable'
  runtime?: 'host' | 'wsl'
}) {
  const activeAccountId =
    overrides?.activeAccountId === undefined ? 'acct-1' : overrides.activeAccountId
  const readingAccountId =
    overrides?.readingAccountId === undefined ? activeAccountId : overrides.readingAccountId
  return decodeAccountsSnapshot({
    claude: {
      accounts: [
        { id: 'acct-1', email: 'one@example.com' },
        { id: 'acct-2', email: 'two@example.com' }
      ],
      activeAccountId,
      activeAccountIdsByRuntime: { host: activeAccountId, wsl: {} }
    },
    codex: {
      accounts: [],
      activeAccountId: null
    },
    rateLimits: {
      claude: {
        provider: 'claude',
        session: {
          usedPercent: 100,
          windowMinutes: 300,
          resetsAt: NOW + 3_600_000,
          resetDescription: null
        },
        weekly: {
          usedPercent: 40,
          windowMinutes: 10_080,
          resetsAt: NOW + 86_400_000,
          resetDescription: null
        },
        rateLimitResetCredits: {
          availableCount: 2,
          nextExpiresAt: NOW + 7_200_000
        },
        claudeResetGrants:
          overrides?.claudeResetGrants !== undefined
            ? overrides.claudeResetGrants
            : {
                grants: [
                  {
                    id: 'grant_5h',
                    kind: 'session',
                    resetsLeft: 2,
                    endsAt: NOW + 7_200_000,
                    clears: ['five_hour']
                  }
                ],
                exhausted: ['five_hour']
              },
        updatedAt: NOW,
        error: null,
        status: overrides?.status ?? 'ok',
        usageMetadata: {
          readingAccount: {
            accountId: readingAccountId,
            runtime: overrides?.runtime ?? 'host',
            wslDistro: overrides?.runtime === 'wsl' ? 'Ubuntu' : null
          },
          ...(overrides?.failureKind ? { failureKind: overrides.failureKind } : {})
        }
      },
      codex: null,
      claudeTarget: {
        runtime: overrides?.runtime ?? 'host',
        wslDistro: overrides?.runtime === 'wsl' ? 'Ubuntu' : null
      },
      inactiveClaudeAccounts: [],
      inactiveCodexAccounts: []
    }
  })
}

describe('mobile Claude reset grants', () => {
  it('decodes claudeResetGrants and keeps snapshot decoding resilient to malformed grant payloads', () => {
    const valid = makeSnapshot()
    const usage = getActiveClaudeAccountUsage(valid)
    expect(usage?.claudeResetGrants?.grants).toHaveLength(1)
    expect(getClaudeResetOffers(usage!, NOW).map((offer) => offer.grantId)).toEqual(['grant_5h'])

    const malformed = makeSnapshot({ claudeResetGrants: { grants: 'bad', exhausted: 123 } })
    expect(getActiveClaudeAccountUsage(malformed)?.claudeResetGrants).toBeUndefined()
  })

  it('does not attribute another account reading to the newly selected Claude account', () => {
    const staleReading = makeSnapshot({ activeAccountId: 'acct-2', readingAccountId: 'acct-1' })
    expect(getActiveClaudeAccountUsage(staleReading)).toBeNull()

    const systemDefault = makeSnapshot({ activeAccountId: null, readingAccountId: null })
    expect(getActiveClaudeAccountUsage(systemDefault)?.claudeResetGrants?.grants[0]?.id).toBe(
      'grant_5h'
    )
  })

  it('blocks redemption while fetching, unavailable, or auth-blocked', () => {
    expect(isClaudeResetBlocked(getActiveClaudeAccountUsage(makeSnapshot()))).toBe(false)
    expect(
      isClaudeResetBlocked(getActiveClaudeAccountUsage(makeSnapshot({ status: 'fetching' })))
    ).toBe(true)
    expect(
      isClaudeResetBlocked(getActiveClaudeAccountUsage(makeSnapshot({ status: 'unavailable' })))
    ).toBe(true)
    expect(
      isClaudeResetBlocked(
        getActiveClaudeAccountUsage(makeSnapshot({ status: 'error', failureKind: 'stale-token' }))
      )
    ).toBe(true)
    expect(
      isClaudeResetBlocked(
        getActiveClaudeAccountUsage(makeSnapshot({ status: 'error', failureKind: 'network' }))
      )
    ).toBe(false)
  })

  it('reuses requestId only when account, grant, and remaining count are unchanged', () => {
    let nextId = 0
    const createId = () => `req-${++nextId}`
    const first = resolveClaudeResetAttempt(
      null,
      { accountId: 'acct-1', grantId: 'grant_5h', resetsLeft: 2 },
      createId
    )
    const retried = resolveClaudeResetAttempt(
      first,
      { accountId: 'acct-1', grantId: 'grant_5h', resetsLeft: 2 },
      createId
    )
    expect(retried.requestId).toBe('req-1')

    const countChanged = resolveClaudeResetAttempt(
      first,
      { accountId: 'acct-1', grantId: 'grant_5h', resetsLeft: 1 },
      createId
    )
    expect(countChanged.requestId).toBe('req-2')

    const accountChanged = resolveClaudeResetAttempt(
      first,
      { accountId: 'acct-2', grantId: 'grant_5h', resetsLeft: 2 },
      createId
    )
    expect(accountChanged.requestId).toBe('req-3')
  })

  it('forwards accounts.useClaudeResetGrant and fails closed on invalid replies', async () => {
    const sendRequest = vi.fn(async () => ({
      ok: true as const,
      result: { outcome: 'reset', state: {} }
    }))
    const outcome = await requestClaudeResetGrant(
      { sendRequest },
      { accountId: 'acct-1', grantId: 'grant_5h', requestId: 'req-1' }
    )
    expect(outcome).toBe('reset')
    expect(sendRequest).toHaveBeenCalledWith(
      'accounts.useClaudeResetGrant',
      { accountId: 'acct-1', grantId: 'grant_5h', requestId: 'req-1' },
      { timeoutMs: 60_000 }
    )

    expect(() => decodeClaudeResetGrantResult({ outcome: 'mystery' })).toThrow()
    expect(() => decodeClaudeResetGrantResult(null)).toThrow()
  })
})
