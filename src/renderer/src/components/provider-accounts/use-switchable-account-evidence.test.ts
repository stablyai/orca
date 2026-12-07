import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import type { ClaudeManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import type { RateLimitState } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  hasMultipleSwitchableAccountsFromSnapshot,
  hasMultipleSwitchableAntigravityFromRateLimits,
  readLocalClaudeSwitchableEvidence
} from './use-switchable-account-evidence'

afterEach(() => {
  vi.unstubAllGlobals()
})

const claudeAccount = (
  id: string,
  extra: Partial<ProviderAccountsSnapshot['claude']['accounts'][number]> = {}
): ProviderAccountsSnapshot['claude']['accounts'][number] => ({
  id,
  email: `${id}@example.test`,
  authMethod: 'subscription-oauth',
  createdAt: 1,
  updatedAt: 1,
  lastAuthenticatedAt: 1,
  ...extra
})

const codexAccount = (
  id: string,
  extra: Partial<ProviderAccountsSnapshot['codex']['accounts'][number]> = {}
): ProviderAccountsSnapshot['codex']['accounts'][number] => ({
  id,
  email: `${id}@example.test`,
  createdAt: 1,
  updatedAt: 1,
  lastAuthenticatedAt: 1,
  ...extra
})

const snapshot = (
  claude: ProviderAccountsSnapshot['claude']['accounts'],
  codex: ProviderAccountsSnapshot['codex']['accounts'],
  failedProviders?: ('claude' | 'codex')[]
): ProviderAccountsSnapshot => ({
  claude: { accounts: claude, activeAccountId: null },
  codex: { accounts: codex, activeAccountId: null },
  rateLimits: null,
  ...(failedProviders ? { failedProviders } : {})
})

describe('switchable account evidence', () => {
  it('excludes needsSignIn, WSL, and failed-provider accounts from the 2+ count', () => {
    const onlyUnusable = snapshot(
      [
        claudeAccount('a'),
        claudeAccount('b', { needsSignIn: true }),
        claudeAccount('c', { managedAuthRuntime: 'wsl' })
      ],
      [codexAccount('x'), codexAccount('y', { managedHomeRuntime: 'wsl' })]
    )
    expect(hasMultipleSwitchableAccountsFromSnapshot(onlyUnusable)).toBe(false)
    expect(hasMultipleSwitchableAccountsFromSnapshot(onlyUnusable, 'claude')).toBe(false)
    expect(hasMultipleSwitchableAccountsFromSnapshot(onlyUnusable, 'codex')).toBe(false)

    const twoClaude = snapshot([claudeAccount('a'), claudeAccount('b')], [])
    expect(hasMultipleSwitchableAccountsFromSnapshot(twoClaude)).toBe(true)
    expect(hasMultipleSwitchableAccountsFromSnapshot(twoClaude, 'claude')).toBe(true)
    expect(hasMultipleSwitchableAccountsFromSnapshot(twoClaude, 'codex')).toBe(false)

    const failedClaude = snapshot([claudeAccount('a'), claudeAccount('b')], [], ['claude'])
    expect(hasMultipleSwitchableAccountsFromSnapshot(failedClaude)).toBe(false)
    expect(hasMultipleSwitchableAccountsFromSnapshot(failedClaude, 'claude')).toBe(false)
  })

  it('requires 2+ verified host Antigravity accounts', () => {
    const account = (accountId: string) => ({
      accountId,
      email: `${accountId}@example.test`,
      active: false,
      rateLimits: null
    })
    const base: Pick<RateLimitState, 'antigravity' | 'antigravityTarget' | 'antigravityAccounts'> =
      {
        antigravityTarget: { runtime: 'host', wslDistro: null },
        antigravity: null,
        antigravityAccounts: [account('a'), account('b')]
      }
    expect(hasMultipleSwitchableAntigravityFromRateLimits(base)).toBe(true)
    expect(
      hasMultipleSwitchableAntigravityFromRateLimits({
        ...base,
        antigravityAccounts: [account('a')]
      })
    ).toBe(false)
    expect(
      hasMultipleSwitchableAntigravityFromRateLimits({
        ...base,
        antigravityTarget: { runtime: 'wsl', wslDistro: 'Ubuntu' }
      })
    ).toBe(false)
    expect(
      hasMultipleSwitchableAntigravityFromRateLimits({
        ...base,
        antigravity: {
          provider: 'antigravity',
          status: 'error',
          session: null,
          weekly: null,
          error: 'offline',
          updatedAt: 1,
          usageMetadata: { unverifiableOwner: true }
        }
      })
    ).toBe(false)
  })

  it('caches local Claude list evidence per unchanged roster and refreshes when the roster changes', async () => {
    const managed = (id: string): ClaudeManagedAccount => ({
      id,
      email: `${id}@example.test`,
      managedAuthPath: `/tmp/${id}`,
      authMethod: 'subscription-oauth',
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1
    })
    const list = vi
      .fn()
      .mockResolvedValueOnce({
        accounts: [claudeAccount('a'), claudeAccount('b', { needsSignIn: true })],
        activeAccountId: 'a'
      })
      .mockResolvedValueOnce({
        accounts: [claudeAccount('a'), claudeAccount('b')],
        activeAccountId: 'a'
      })
    vi.stubGlobal('window', { api: { claudeAccounts: { list } } })

    const singleRoster = [managed('a')]
    expect(await readLocalClaudeSwitchableEvidence(singleRoster)).toBe(false)
    expect(list).toHaveBeenCalledTimes(0)

    const unchangedRoster = [managed('a'), managed('b')]
    const results = await Promise.all(
      Array.from({ length: 100 }, () => readLocalClaudeSwitchableEvidence(unchangedRoster))
    )
    expect(results.every((value) => value === false)).toBe(true)
    expect(await readLocalClaudeSwitchableEvidence(unchangedRoster)).toBe(false)
    expect(list).toHaveBeenCalledTimes(1)

    const refreshedRoster = [managed('a'), managed('b')]
    expect(await readLocalClaudeSwitchableEvidence(refreshedRoster)).toBe(true)
    expect(list).toHaveBeenCalledTimes(2)
  })
})
