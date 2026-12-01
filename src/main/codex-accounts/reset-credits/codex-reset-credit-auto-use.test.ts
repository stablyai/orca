import { afterEach, expect, it, vi } from 'vitest'
import type { CodexManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import type { RateLimitState } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { createEmptyRateLimitState } from '../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { createCodexAccountSettings } from '../account-management/codex-account-settings-fixture'
import {
  CODEX_EXPIRING_RESET_WINDOW_MS,
  createExpiringCodexResetCheck
} from './codex-reset-credit-auto-use'

const NOW = Date.UTC(2026, 0, 1)
const ACCOUNT: CodexManagedAccount = {
  id: 'saved',
  email: 'user@example.test',
  managedHomePath: '/saved',
  createdAt: 1,
  updatedAt: 1,
  lastAuthenticatedAt: 1,
  autoUseExpiringReset: true
}

function reading(expiresAt: number, accountId = ACCOUNT.id): RateLimitState {
  const state = createEmptyRateLimitState()
  return {
    ...state,
    codex: {
      provider: 'codex',
      status: 'ok',
      updatedAt: NOW,
      error: null,
      session: null,
      weekly: null,
      rateLimitResetCredits: { availableCount: 1, nextExpiresAt: expiresAt },
      usageMetadata: {
        readingAccount: { ...state.codexTarget, accountId }
      }
    }
  }
}

function setup(initialAccount = ACCOUNT) {
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  let account = initialAccount
  const refresh = vi.fn<() => Promise<RateLimitState>>()
  const consume = vi.fn<Parameters<typeof createExpiringCodexResetCheck>[0]['consume']>()
  consume.mockImplementation(async (_key, scope) => ({
    outcome: 'reset',
    codex: { accounts: [], activeAccountId: account.id },
    rateLimits: createEmptyRateLimitState(),
    scope
  }))
  const onResult = vi.fn()
  const check = createExpiringCodexResetCheck({
    store: {
      getSettings: () =>
        createCodexAccountSettings('/saved', {
          codexManagedAccounts: [account],
          activeCodexManagedAccountIdsByRuntime: { host: account.id, wsl: {} }
        })
    },
    rateLimits: {
      getState: async () => createEmptyRateLimitState(),
      refreshCodexForExpiringReset: refresh
    },
    ledger: { get: () => undefined, getPendingForAccount: () => null },
    consume,
    onResult
  })
  return {
    check,
    refresh,
    consume,
    onResult,
    setAccount: (next: CodexManagedAccount) => {
      account = next
    }
  }
}

afterEach(() => vi.restoreAllMocks())

it('never polls Codex when the selected account has not opted in', async () => {
  const harness = setup({ ...ACCOUNT, autoUseExpiringReset: false })
  await harness.check()
  expect(harness.refresh).not.toHaveBeenCalled()
  expect(harness.consume).not.toHaveBeenCalled()
})

it('checks the deadline and keeps the same automatic attempt identity after a temporary failure', async () => {
  const harness = setup()
  const expiresAt = NOW + CODEX_EXPIRING_RESET_WINDOW_MS
  harness.refresh
    .mockResolvedValueOnce(reading(expiresAt + 1))
    .mockResolvedValueOnce(reading(expiresAt))
    .mockResolvedValueOnce(reading(expiresAt))
    .mockResolvedValueOnce(reading(NOW))
  harness.consume.mockRejectedValueOnce(new Error('temporary connection error'))

  await harness.check()
  expect(harness.consume).not.toHaveBeenCalled()
  await expect(harness.check()).rejects.toThrow('temporary connection error')
  expect(harness.onResult).toHaveBeenLastCalledWith(ACCOUNT, 'retrying')
  await harness.check()
  expect(harness.consume.mock.calls).toHaveLength(2)
  expect(harness.consume.mock.calls[1]).toEqual(harness.consume.mock.calls[0])
  expect(harness.onResult).toHaveBeenLastCalledWith(ACCOUNT, 'reset')

  await harness.check()
  expect(harness.consume.mock.calls).toHaveLength(2)
})

it('discards a response if the account changed during refresh or the quota belongs to another login', async () => {
  const harness = setup()
  const expiresAt = NOW + 60_000
  harness.refresh
    .mockImplementationOnce(async () => {
      harness.setAccount({ ...ACCOUNT, updatedAt: 2 })
      return reading(expiresAt)
    })
    .mockResolvedValueOnce(reading(expiresAt, 'other-account'))

  await harness.check()
  await harness.check()
  expect(harness.consume).not.toHaveBeenCalled()
})
