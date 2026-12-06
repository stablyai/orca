import {
  codexAutomaticResetStillAllowed,
  codexUsageNeedsReset,
  type CodexAutomaticResetPolicy
} from '../../../shared/agent-accounts/codex/codex-automatic-reset-policy'
import type {
  CodexManagedAccount,
  CodexManagedAccountSummary
} from '../../../shared/agent-accounts/managed-account-types'
import {
  buildCodexResetCreditExpectedScope,
  type CodexResetCreditExpectedScope
} from '../../../shared/agent-accounts/codex/codex-reset-credit-scope'
import type {
  RateLimitState,
  RateLimitRuntimeTarget
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { Store } from '../../persistence/loading-store/store'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import type { CodexResetCreditRejectedBeforeProviderReason } from '../account-management/codex-account-service-types'
import type { CodexManagedHomePath } from '../managed-homes/codex-managed-home-path'
import { resetScopeKey } from './codex-reset-credit-ledger'
import {
  getCodexSelectionTargetForAccount,
  getSelectedCodexAccountIdForTarget
} from '../account-management/runtime-selection'
import { normalizeCodexAccountSelectionTarget } from '../../../shared/agent-accounts/codex/codex-selection-lane'

export type CodexResetCreditScopeValidation =
  | { kind: 'settledReplay' }
  | {
      kind: 'providerMutation'
      requireCurrentOffer: boolean
      automaticPolicy?: CodexAutomaticResetPolicy
    }

export class CodexResetCreditScopeRejection extends Error {
  constructor(
    readonly reason: CodexResetCreditRejectedBeforeProviderReason,
    readonly rateLimits: RateLimitState,
    message: string
  ) {
    super(message)
    this.name = 'CodexResetCreditScopeRejection'
  }
}

type CodexResetCreditScopeDependencies = {
  store: Store
  rateLimits: RateLimitService
  managedHomePaths: CodexManagedHomePath
  toSummary: (account: CodexManagedAccount) => CodexManagedAccountSummary
}

function sameTarget(left: RateLimitRuntimeTarget, right: RateLimitRuntimeTarget): boolean {
  return left.runtime === right.runtime && left.wslDistro === right.wslDistro
}

export async function validateCodexResetCreditScope(
  expectedScope: CodexResetCreditExpectedScope,
  validation: CodexResetCreditScopeValidation,
  dependencies: CodexResetCreditScopeDependencies
): Promise<{ managedHomePath: string; rateLimits: RateLimitState }> {
  const rateLimitState = await dependencies.rateLimits.getState()
  if (!sameTarget(rateLimitState.codexTarget, expectedScope.target)) {
    throw new CodexResetCreditScopeRejection(
      'targetChanged',
      rateLimitState,
      'The active Codex rate-limit target changed before reset.'
    )
  }
  const settings = dependencies.store.getSettings()
  if (
    getSelectedCodexAccountIdForTarget(settings, expectedScope.target) !== expectedScope.accountId
  ) {
    throw new CodexResetCreditScopeRejection(
      'accountChanged',
      rateLimitState,
      'The selected Codex account changed before reset.'
    )
  }
  const account = settings.codexManagedAccounts.find(
    (candidate) => candidate.id === expectedScope.accountId
  )
  if (!account || account.updatedAt !== expectedScope.accountRevision) {
    throw new CodexResetCreditScopeRejection(
      'accountRevisionChanged',
      rateLimitState,
      'The selected Codex account was updated before reset.'
    )
  }
  const accountTarget = normalizeCodexAccountSelectionTarget(
    getCodexSelectionTargetForAccount(account)
  )
  if (!sameTarget(accountTarget, expectedScope.target)) {
    throw new CodexResetCreditScopeRejection(
      'accountRuntimeChanged',
      rateLimitState,
      'The selected Codex account belongs to a different runtime.'
    )
  }
  if (validation.kind === 'providerMutation' && validation.automaticPolicy !== undefined) {
    const policy = validation.automaticPolicy
    if (
      !codexAutomaticResetStillAllowed(account, policy, Date.now()) ||
      rateLimitState.codex?.status !== 'ok' ||
      rateLimitState.codex.usageMetadata?.readingAccount?.accountId !== expectedScope.accountId ||
      (rateLimitState.codex.rateLimitResetCredits?.nextExpiresAt ?? null) !== policy.expiresAt ||
      (policy.kind === 'low-quota' && !codexUsageNeedsReset(rateLimitState.codex))
    ) {
      throw new CodexResetCreditScopeRejection(
        'offerUnavailable',
        rateLimitState,
        'The automatic Codex reset is disabled, expired, or no longer available.'
      )
    }
  }
  if (validation.kind === 'providerMutation' && validation.requireCurrentOffer) {
    const currentScope = buildCodexResetCreditExpectedScope({
      target: rateLimitState.codexTarget,
      account: dependencies.toSummary(account),
      limits: rateLimitState.codex
    })
    if (!currentScope) {
      throw new CodexResetCreditScopeRejection(
        'offerUnavailable',
        rateLimitState,
        'The Codex reset-credit offer is no longer available.'
      )
    }
    if (resetScopeKey(expectedScope) !== resetScopeKey(currentScope)) {
      throw new CodexResetCreditScopeRejection(
        'offerChanged',
        rateLimitState,
        'The Codex reset-credit offer changed before reset.'
      )
    }
  }
  if (validation.kind === 'providerMutation' && expectedScope.target.runtime === 'host') {
    dependencies.managedHomePaths.assertHostOwnership(account.managedHomePath, account.id)
  }
  return { managedHomePath: account.managedHomePath, rateLimits: rateLimitState }
}

export function canDispatchAutomaticCodexReset(
  settings: ReturnType<Store['getSettings']>,
  scope: CodexResetCreditExpectedScope,
  policy: CodexAutomaticResetPolicy
): boolean {
  return (
    getSelectedCodexAccountIdForTarget(settings, scope.target) === scope.accountId &&
    settings.codexManagedAccounts.some(
      (account) =>
        account.id === scope.accountId &&
        account.updatedAt === scope.accountRevision &&
        codexAutomaticResetStillAllowed(account, policy, Date.now())
    )
  )
}
