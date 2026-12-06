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

export { CODEX_EXPIRING_RESET_WINDOW_MS } from '../../../shared/agent-accounts/codex/codex-automatic-reset-policy'
import {
  codexAutomaticResetEnabled,
  codexAutomaticResetPolicy,
  codexUsageNeedsReset,
  type CodexAutomaticResetKind,
  type CodexAutomaticResetPolicy
} from '../../../shared/agent-accounts/codex/codex-automatic-reset-policy'
import { expiringResetKey, lowQuotaResetKey } from './codex-automatic-reset-attempt-key'

type AutoUseDependencies = {
  store: Pick<Store, 'getSettings'>
  rateLimits: Pick<RateLimitService, 'getState' | 'refreshCodexForExpiringReset'>
  ledger: Pick<CodexResetCreditLedger, 'get' | 'getPendingForAccount' | 'hasRecentReset'>
  onResult: (
    account: CodexManagedAccount,
    status: CodexExpiringResetStatus,
    kind: CodexAutomaticResetKind
  ) => void
  consume: (
    key: string,
    scope: CodexResetCreditExpectedScope,
    policy: CodexAutomaticResetPolicy
  ) => Promise<CodexResetCreditConsumeResult>
}

function selectedOptedInAccount(state: RateLimitState, store: AutoUseDependencies['store']) {
  const settings = store.getSettings()
  const id = getSelectedCodexAccountIdForTarget(settings, state.codexTarget)
  return settings.codexManagedAccounts.find(
    (account) => account.id === id && codexAutomaticResetEnabled(account)
  )
}

export function isExpiredAutomaticCodexReset(
  key: string,
  scope: CodexResetCreditExpectedScope
): boolean {
  const expiry = codexResetCreditScopeExpiry(scope)
  return (
    expiry !== null &&
    expiry <= Date.now() &&
    (key === expiringResetKey(scope, expiry) ||
      key === expiringResetKey(scope, expiry, 1) ||
      key === lowQuotaResetKey(scope))
  )
}

export function createAutomaticCodexResetCheck(
  deps: AutoUseDependencies
): (usageChanged?: boolean) => Promise<void> {
  let checking = false
  let lastUsageKey: string | undefined
  return async (usageChanged = false) => {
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
      if (deps.ledger.hasRecentReset(initial.codexTarget, account, Date.now())) {
        return
      }
      if (usageChanged) {
        if (
          account.autoUseResetOnLowQuota !== true ||
          !initial.codex ||
          !codexUsageNeedsReset(initial.codex)
        ) {
          return
        }
        const usageKey = JSON.stringify([
          account.id,
          account.updatedAt,
          initial.codexTarget,
          initial.codex.session,
          initial.codex.weekly,
          initial.codex.rateLimitResetCredits
        ])
        if (lastUsageKey === usageKey) {
          return
        }
        lastUsageKey = usageKey
      }
      const refreshed = await deps.rateLimits.refreshCodexForExpiringReset(initial.codexTarget)
      const selected = selectedOptedInAccount(refreshed, deps.store)
      if (selected?.id !== account.id || selected.updatedAt !== account.updatedAt) {
        return
      }
      const limits = refreshed.codex
      let policy = codexAutomaticResetPolicy(selected, limits, Date.now())
      if (
        limits?.status !== 'ok' ||
        limits.usageMetadata?.readingAccount?.accountId !== selected.id ||
        policy === null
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
      const pending = deps.ledger.getPendingForAccount(scope.target, selected)
      if (pending && pending.idempotencyKey === lowQuotaResetKey(pending.expectedScope)) {
        const retryPolicy = codexAutomaticResetPolicy(selected, limits, Date.now(), 'low-quota')
        if (!retryPolicy) {
          return
        }
        policy = retryPolicy
      }
      const previousKey =
        policy.kind === 'expiry'
          ? expiringResetKey(scope, policy.expiresAt, 1)
          : lowQuotaResetKey(scope)
      const previousAttempt = deps.ledger.get(previousKey)
      const key =
        previousAttempt?.expectedScope.accountRevision === scope.accountRevision
          ? previousKey
          : policy.kind === 'expiry'
            ? expiringResetKey(scope, policy.expiresAt)
            : previousKey
      const attempt = deps.ledger.get(key)
      if (attempt?.state === 'settled') {
        return
      }
      if (pending && pending.idempotencyKey !== key) {
        return
      }
      try {
        const result = await deps.consume(key, pending?.expectedScope ?? scope, policy)
        deps.onResult(selected, 'outcome' in result ? result.outcome : 'offerChanged', policy.kind)
      } catch (error) {
        deps.onResult(selected, 'retrying', policy.kind)
        throw error
      }
    } finally {
      checking = false
    }
  }
}
