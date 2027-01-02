import { expect, it } from 'vitest'
import { createEmptyRateLimitState } from '#shared/agent-usage/rate-limits/rate-limit-state-factory'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { needsSavedClaudeRefresh } from './saved-claude-refresh'

it('ages a saved login even when the active provider observations have stopped advancing', () => {
  const now = 1_800_000_000_000
  const cachedAt = now - 60 * 60_000
  const cached: ProviderRateLimits = {
    provider: 'claude',
    session: { usedPercent: 20, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    status: 'ok',
    error: null,
    updatedAt: cachedAt
  }
  const saved = {
    id: 'saved',
    email: 'saved@example.com',
    authMethod: 'subscription-oauth' as const,
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  }
  const snapshot = {
    claude: { accounts: [saved], activeAccountId: null },
    codex: { accounts: [], activeAccountId: null },
    rateLimits: createEmptyRateLimitState({
      claude: cached,
      codex: { ...cached, provider: 'codex' },
      inactiveClaudeAccounts: [
        { accountId: saved.id, rateLimits: cached, updatedAt: cachedAt, isFetching: false }
      ]
    })
  }
  expect(needsSavedClaudeRefresh(snapshot, cachedAt)).toBe(false)
  expect(needsSavedClaudeRefresh(snapshot, now)).toBe(true)

  const wsl = {
    ...snapshot,
    claude: { accounts: [saved], activeAccountId: saved.id },
    rateLimits: {
      ...snapshot.rateLimits,
      claudeTarget: { runtime: 'wsl' as const, wslDistro: 'Ubuntu' },
      inactiveClaudeAccounts: [
        {
          accountId: 'claude-system-default',
          rateLimits: { ...cached, updatedAt: now },
          updatedAt: now,
          isFetching: false
        }
      ]
    }
  }
  expect(needsSavedClaudeRefresh(wsl, now)).toBe(true)
  const systemOnly = { ...wsl, claude: { accounts: [], activeAccountId: null } }
  expect(needsSavedClaudeRefresh(systemOnly, now)).toBe(false)
  expect(
    needsSavedClaudeRefresh(
      { ...systemOnly, rateLimits: { ...wsl.rateLimits, inactiveClaudeAccounts: [] } },
      now
    )
  ).toBe(true)
})
