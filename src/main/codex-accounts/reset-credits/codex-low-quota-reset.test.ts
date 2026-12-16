import { afterEach, expect, it, vi } from 'vitest'
import { createEmptyRateLimitState } from '../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { parseCodexResetCreditAttemptLedger } from '../../../shared/agent-accounts/codex/codex-reset-credit-attempt-ledger'
import { codexAutomaticResetPolicy } from '../../../shared/agent-accounts/codex/codex-automatic-reset-policy'
import { buildCodexResetCreditExpectedScope } from '../../../shared/agent-accounts/codex/codex-reset-credit-scope'
import type { CodexManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { createCodexAccountSettings } from '../account-management/codex-account-settings-fixture'
import { createAutomaticCodexResetCheck } from './codex-reset-credit-auto-use'
import { lowQuotaResetKey } from './codex-automatic-reset-attempt-key'
import { CodexResetCreditLedger } from './codex-reset-credit-ledger'
import { canDispatchAutomaticCodexReset } from './codex-reset-credit-scope-validation'

const NOW = Date.UTC(2026, 11, 6)
const ACCOUNT: CodexManagedAccount = {
  id: 'saved',
  email: 'user@example.test',
  managedHomePath: '/saved',
  createdAt: 1,
  updatedAt: 1,
  lastAuthenticatedAt: 1,
  autoUseResetOnLowQuota: true
}
const target = { runtime: 'host' as const, wslDistro: null }
function limits(usedPercent = 99): ProviderRateLimits {
  return {
    provider: 'codex',
    status: 'ok',
    updatedAt: NOW,
    error: null,
    session: {
      usedPercent,
      windowMinutes: 300,
      resetDescription: null,
      resetsAt: NOW + 300 * 60_000
    },
    weekly: null,
    rateLimitResetCredits: { availableCount: 2, nextExpiresAt: NOW + 86_400_000 },
    usageMetadata: { readingAccount: { ...target, accountId: ACCOUNT.id } }
  }
}
afterEach(() => vi.restoreAllMocks())

it('revokes an admitted automatic spend when consent, account identity or selection changes', () => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  const scope = buildCodexResetCreditExpectedScope({ target, account: ACCOUNT, limits: limits() })
  const policy = codexAutomaticResetPolicy(ACCOUNT, limits(), NOW)
  if (!scope || !policy) {
    throw new Error('Expected a scoped automatic reset')
  }
  const settings = createCodexAccountSettings('/saved', {
    codexManagedAccounts: [ACCOUNT],
    activeCodexManagedAccountIdsByRuntime: { host: ACCOUNT.id, wsl: {} }
  })
  expect(canDispatchAutomaticCodexReset(settings, scope, policy)).toBe(true)
  expect(
    canDispatchAutomaticCodexReset(
      { ...settings, codexManagedAccounts: [{ ...ACCOUNT, autoUseResetOnLowQuota: false }] },
      scope,
      policy
    )
  ).toBe(false)
  expect(
    canDispatchAutomaticCodexReset(
      { ...settings, codexManagedAccounts: [{ ...ACCOUNT, updatedAt: 2 }] },
      scope,
      policy
    )
  ).toBe(false)
  expect(
    canDispatchAutomaticCodexReset(
      { ...settings, activeCodexManagedAccountIdsByRuntime: { host: 'other', wsl: {} } },
      scope,
      policy
    )
  ).toBe(false)
})

it('requires separate consent, 1% remaining, a usable credit and a successful quota reading', () => {
  expect(codexAutomaticResetPolicy(ACCOUNT, limits(97), NOW)).toBeNull()
  expect(codexAutomaticResetPolicy(ACCOUNT, limits(98.99), NOW)).toBeNull()
  expect(codexAutomaticResetPolicy(ACCOUNT, limits(), NOW)).toEqual({
    kind: 'low-quota',
    expiresAt: NOW + 86_400_000
  })
  expect(codexAutomaticResetPolicy({ autoUseExpiringReset: true }, limits(), NOW)).toBeNull()
  expect(codexAutomaticResetPolicy(ACCOUNT, { ...limits(), status: 'error' }, NOW)).toBeNull()
  expect(
    codexAutomaticResetPolicy(
      ACCOUNT,
      {
        ...limits(),
        rateLimitResetCredits: { availableCount: 0 }
      },
      NOW
    )
  ).toBeNull()
  expect(
    codexAutomaticResetPolicy(
      ACCOUNT,
      {
        ...limits(),
        session: null,
        weekly: limits().session
      },
      NOW
    )?.kind
  ).toBe('low-quota')
})

it('keeps one durable attempt per quota window despite newer percentages, fetches and credit rows', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  let current = limits()
  let persisted = parseCodexResetCreditAttemptLedger({ version: 1, attempts: [] })
  const store = {
    getCodexResetCreditAttemptLedger: () => persisted,
    replaceCodexResetCreditAttemptLedgerAndFlush: async (next: typeof persisted) => {
      persisted = parseCodexResetCreditAttemptLedger(next)
    }
  }
  let consumed = 0
  let release: (() => void) | undefined
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  const makeCheck = () => {
    const ledger = new CodexResetCreditLedger(store)
    return createAutomaticCodexResetCheck({
      store: {
        getSettings: () =>
          createCodexAccountSettings('/saved', {
            codexManagedAccounts: [ACCOUNT],
            activeCodexManagedAccountIdsByRuntime: { host: ACCOUNT.id, wsl: {} }
          })
      },
      rateLimits: {
        getState: async () => ({ ...createEmptyRateLimitState(), codex: current }),
        refreshCodexForExpiringReset: async () => ({
          ...createEmptyRateLimitState(),
          codex: current
        })
      },
      ledger,
      onResult: () => {},
      consume: async (key, scope) => {
        consumed += 1
        const attempt = ledger.createFresh(key, scope)
        await ledger.markProviderPending(key, attempt)
        await held
        await ledger.markSettled(key, attempt, 'reset')
        return {
          outcome: 'reset',
          codex: { accounts: [], activeAccountId: ACCOUNT.id },
          rateLimits: createEmptyRateLimitState(),
          scope
        }
      }
    })
  }
  const check = makeCheck()
  const inFlight = check()
  await check()
  release?.()
  await inFlight
  expect(consumed).toBe(1)
  const originalScope = buildCodexResetCreditExpectedScope({
    target,
    account: ACCOUNT,
    limits: current
  })
  expect(originalScope).not.toBeNull()
  vi.mocked(Date.now).mockReturnValue(NOW + 180_000)
  current = {
    ...limits(100),
    updatedAt: NOW + 180_000,
    rateLimitResetCredits: { availableCount: 1, nextExpiresAt: NOW + 86_400_000 }
  }
  const nextScope = buildCodexResetCreditExpectedScope({
    target,
    account: ACCOUNT,
    limits: current
  })
  if (!originalScope || !nextScope) {
    throw new Error('Expected scoped quota readings')
  }
  expect(lowQuotaResetKey(nextScope)).toBe(lowQuotaResetKey(originalScope))
  await makeCheck()()
  expect(consumed).toBe(1)
  current = {
    ...current,
    session: {
      usedPercent: 99,
      windowMinutes: 300,
      resetDescription: null,
      resetsAt: NOW + 600 * 60_000
    }
  }
  await makeCheck()()
  expect(consumed).toBe(2)
})
