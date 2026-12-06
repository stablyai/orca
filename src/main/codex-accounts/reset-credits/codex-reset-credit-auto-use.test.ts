import { afterEach, expect, it, vi } from 'vitest'
import { parseCodexResetCreditAttemptLedger } from '../../../shared/agent-accounts/codex/codex-reset-credit-attempt-ledger'
import { CodexResetCreditLedger } from './codex-reset-credit-ledger'
import type { CodexManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import type { RateLimitState } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { createEmptyRateLimitState } from '../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { createCodexAccountSettings } from '../account-management/codex-account-settings-fixture'
import {
  CODEX_EXPIRING_RESET_WINDOW_MS,
  createAutomaticCodexResetCheck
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
  const consume = vi.fn<Parameters<typeof createAutomaticCodexResetCheck>[0]['consume']>()
  consume.mockImplementation(async (_key, scope) => ({
    outcome: 'reset',
    codex: { accounts: [], activeAccountId: account.id },
    rateLimits: createEmptyRateLimitState(),
    scope
  }))
  const onResult = vi.fn()
  const check = createAutomaticCodexResetCheck({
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
    ledger: { get: () => undefined, getPendingForAccount: () => null, hasRecentReset: () => false },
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
  expect(harness.onResult).toHaveBeenLastCalledWith(ACCOUNT, 'retrying', 'expiry')
  await harness.check()
  expect(harness.consume.mock.calls).toHaveLength(2)
  expect(harness.consume.mock.calls[1]).toEqual(harness.consume.mock.calls[0])
  expect(harness.onResult).toHaveBeenLastCalledWith(ACCOUNT, 'reset', 'expiry')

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

it('uses a different attempt identity when the saved login is replaced', async () => {
  const harness = setup()
  harness.refresh.mockResolvedValue(reading(NOW + 60_000))

  await harness.check()
  harness.setAccount({ ...ACCOUNT, updatedAt: ACCOUNT.updatedAt + 1 })
  await harness.check()

  const keys = harness.consume.mock.calls.map(([key]) => key)
  expect(keys).toHaveLength(2)
  expect(new Set(keys).size).toBe(2)
})

it('leaves an unresolved manual attempt protected but lets a later offer replace an expired automatic attempt', async () => {
  const harness = setup()
  const expiresAt = NOW + 60_000
  harness.refresh.mockResolvedValue(reading(expiresAt))
  await harness.check()
  const automatic = harness.consume.mock.calls.at(0)
  if (!automatic) {
    throw new Error('Expected an automatic attempt')
  }
  const [oldKey, scope] = automatic
  const manualKey = '8ddddddd-dddd-4ddd-8ddd-dddddddddddd'
  const initialLedger = (idempotencyKey: string) =>
    parseCodexResetCreditAttemptLedger({
      version: 1,
      attempts: [{ idempotencyKey, expectedScope: scope, state: 'providerPending' }]
    })
  vi.mocked(Date.now).mockReturnValue(expiresAt + 1)
  const manual = new CodexResetCreditLedger({
    getCodexResetCreditAttemptLedger: () => initialLedger(manualKey),
    replaceCodexResetCreditAttemptLedgerAndFlush: async () => {}
  })
  expect(manual.getPendingForAccount(scope.target, ACCOUNT)?.idempotencyKey).toBe(manualKey)

  let persisted = initialLedger(oldKey)
  const automaticLedger = new CodexResetCreditLedger({
    getCodexResetCreditAttemptLedger: () => persisted,
    replaceCodexResetCreditAttemptLedgerAndFlush: async (next) => {
      persisted = parseCodexResetCreditAttemptLedger(next)
    }
  })
  expect(automaticLedger.getPendingForAccount(scope.target, ACCOUNT)).toBeNull()
  const nextScope = { ...scope, offerRevision: 'v1:[1,1,1767226000000]' }
  const nextKey = '8bbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  await automaticLedger.markProviderPending(
    nextKey,
    automaticLedger.createFresh(nextKey, nextScope)
  )
  expect(persisted.attempts.map((attempt) => attempt.idempotencyKey)).toEqual([nextKey])
})

it('removes the exact pending reservation when an automatic attempt stops before contacting Codex', async () => {
  const harness = setup()
  harness.refresh.mockResolvedValue(reading(NOW + 60_000))
  await harness.check()
  const sent = harness.consume.mock.calls.at(0)
  if (!sent) {
    throw new Error('Expected an automatic reset request')
  }
  const [key, scope] = sent
  let persisted = parseCodexResetCreditAttemptLedger({ version: 1, attempts: [] })
  const ledger = new CodexResetCreditLedger({
    getCodexResetCreditAttemptLedger: () => persisted,
    replaceCodexResetCreditAttemptLedgerAndFlush: async (next) => {
      persisted = parseCodexResetCreditAttemptLedger(next)
    }
  })

  const attempt = ledger.createFresh(key, scope)
  await ledger.markProviderPending(key, attempt)
  expect(ledger.getPendingForAccount(scope.target, ACCOUNT)?.idempotencyKey).toBe(key)

  await ledger.discardBeforeProvider(key, attempt)
  expect(ledger.getPendingForAccount(scope.target, ACCOUNT)).toBeNull()
  expect(ledger.get(key)).toBeUndefined()
  expect(persisted.attempts).toEqual([])
})
