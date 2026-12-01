import { createHash } from 'node:crypto'
import {
  buildCodexResetCreditExpectedScope,
  codexResetCreditScopeExpiry,
  type CodexResetCreditExpectedScope
} from '../../../shared/agent-accounts/codex/codex-reset-credit-scope'
import type { RateLimitState } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type {
  CodexExpiringResetStatus,
  CodexManagedAccount
} from '../../../shared/agent-accounts/managed-account-types'
import type { Store } from '../../persistence/loading-store/store'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import { getSelectedCodexAccountIdForTarget } from '../account-management/runtime-selection'
import type { CodexResetCreditConsumeResult } from '../account-management/codex-account-service-types'
import type { CodexResetCreditLedger } from './codex-reset-credit-ledger'

export const CODEX_EXPIRING_RESET_WINDOW_MS = 30 * 60_000

type AutoUseDependencies = {
  store: Pick<Store, 'getSettings'>
  rateLimits: Pick<RateLimitService, 'getState' | 'refreshCodexForExpiringReset'>
  ledger: Pick<CodexResetCreditLedger, 'get' | 'getPendingForAccount'>
  onResult: (account: CodexManagedAccount, status: CodexExpiringResetStatus) => void
  consume: (
    key: string,
    scope: CodexResetCreditExpectedScope,
    expiresAt: number
  ) => Promise<CodexResetCreditConsumeResult>
}

function selectedOptedInAccount(state: RateLimitState, store: AutoUseDependencies['store']) {
  const settings = store.getSettings()
  const id = getSelectedCodexAccountIdForTarget(settings, state.codexTarget)
  return settings.codexManagedAccounts.find(
    (account) => account.id === id && account.autoUseExpiringReset === true
  )
}

function expiringResetKey(
  scope: CodexResetCreditExpectedScope,
  expiresAt: number,
  version: 1 | 2 = 2
): string {
  const identity =
    version === 1
      ? ['orca-expiring-codex-reset-v1', scope.target, scope.accountId, expiresAt]
      : [
          'orca-expiring-codex-reset-v2',
          scope.target,
          scope.accountId,
          scope.accountRevision,
          expiresAt
        ]
  const hash = createHash('sha256').update(JSON.stringify(identity)).digest('hex')
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`
}

export function isExpiredAutomaticCodexReset(
  key: string,
  scope: CodexResetCreditExpectedScope
): boolean {
  const expiry = codexResetCreditScopeExpiry(scope)
  return (
    expiry !== null &&
    expiry <= Date.now() &&
    (key === expiringResetKey(scope, expiry) || key === expiringResetKey(scope, expiry, 1))
  )
}

export function createExpiringCodexResetCheck(deps: AutoUseDependencies): () => Promise<void> {
  let checking = false
  return async () => {
    if (checking) {
      return
    }
    checking = true
    try {
      const initial = await deps.rateLimits.getState()
      const account = selectedOptedInAccount(initial, deps.store)
      if (!account) {
        return
      }
      const refreshed = await deps.rateLimits.refreshCodexForExpiringReset(initial.codexTarget)
      const selected = selectedOptedInAccount(refreshed, deps.store)
      if (selected?.id !== account.id || selected.updatedAt !== account.updatedAt) {
        return
      }
      const limits = refreshed.codex
      const expiresAt = limits?.rateLimitResetCredits?.nextExpiresAt
      const now = Date.now()
      if (
        limits?.status !== 'ok' ||
        limits.usageMetadata?.readingAccount?.accountId !== selected.id ||
        typeof expiresAt !== 'number' ||
        !Number.isSafeInteger(expiresAt) ||
        expiresAt <= now ||
        expiresAt - now > CODEX_EXPIRING_RESET_WINDOW_MS
      ) {
        return
      }
      const scope = buildCodexResetCreditExpectedScope({
        target: refreshed.codexTarget,
        account: selected,
        limits
      })
      if (!scope) {
        return
      }
      const previousKey = expiringResetKey(scope, expiresAt, 1)
      const previousAttempt = deps.ledger.get(previousKey)
      const key =
        previousAttempt?.expectedScope.accountRevision === scope.accountRevision
          ? previousKey
          : expiringResetKey(scope, expiresAt)
      const attempt = deps.ledger.get(key)
      if (attempt?.state === 'settled') {
        return
      }
      const pending = deps.ledger.getPendingForAccount(scope.target, selected)
      if (pending && pending.idempotencyKey !== key) {
        return
      }
      try {
        const result = await deps.consume(key, pending?.expectedScope ?? scope, expiresAt)
        deps.onResult(selected, 'outcome' in result ? result.outcome : 'offerChanged')
      } catch (error) {
        deps.onResult(selected, 'retrying')
        throw error
      }
    } finally {
      checking = false
    }
  }
}
