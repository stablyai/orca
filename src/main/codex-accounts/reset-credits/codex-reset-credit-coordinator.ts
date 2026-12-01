import { randomUUID } from 'node:crypto'
import type {
  CodexManagedAccount,
  CodexExpiringResetStatus,
  CodexManagedAccountSummary,
  CodexRateLimitAccountsState
} from '../../../shared/agent-accounts/managed-account-types'
import {
  buildCodexResetCreditExpectedScope,
  type CodexResetCreditExpectedScope
} from '../../../shared/agent-accounts/codex/codex-reset-credit-scope'
import type {
  CodexRateLimitResetResult,
  RateLimitState,
  RateLimitRuntimeTarget
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { Store } from '../../persistence/loading-store/store'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import type { CodexRuntimeHomeService } from '../runtime-home-service'
import { getSelectedCodexAccountIdForTarget } from '../account-management/runtime-selection'
import { ManagedCodexHomeTemporarilyUnavailableError } from '../managed-homes/host-codex-managed-home-ownership'
import type {
  CodexResetCreditConsumeResult,
  CodexResetCreditConsumedResult
} from '../account-management/codex-account-service-types'
import type { CodexManagedHomePath } from '../managed-homes/codex-managed-home-path'
import {
  CodexResetCreditLedger,
  resetAccountScopeKey,
  resetScopeKey,
  type CodexResetCreditAttempt
} from './codex-reset-credit-ledger'
import {
  CodexResetCreditScopeRejection,
  validateCodexResetCreditScope,
  type CodexResetCreditScopeValidation
} from './codex-reset-credit-scope-validation'

import {
  createExpiringCodexResetCheck,
  isExpiredAutomaticCodexReset
} from './codex-reset-credit-auto-use'

function sameTarget(left: RateLimitRuntimeTarget, right: RateLimitRuntimeTarget): boolean {
  return left.runtime === right.runtime && left.wslDistro === right.wslDistro
}

type CodexResetCreditCoordinatorDependencies = {
  store: Store
  rateLimits: RateLimitService
  runtimeHome: CodexRuntimeHomeService
  managedHomePaths: CodexManagedHomePath
  serializeMutation: <T>(operation: () => Promise<T>) => Promise<T>
  getSnapshot: () => Promise<CodexRateLimitAccountsState>
  toSummary: (account: CodexManagedAccount) => CodexManagedAccountSummary
  onAutomaticResult: (account: CodexManagedAccount, status: CodexExpiringResetStatus) => void
}

export class CodexResetCreditCoordinator {
  private readonly ledger: CodexResetCreditLedger
  readonly checkExpiringCredit: () => Promise<void>

  constructor(private readonly dependencies: CodexResetCreditCoordinatorDependencies) {
    this.ledger = new CodexResetCreditLedger(dependencies.store)
    this.checkExpiringCredit = createExpiringCodexResetCheck({
      store: dependencies.store,
      rateLimits: dependencies.rateLimits,
      ledger: this.ledger,
      onResult: dependencies.onAutomaticResult,
      consume: (key, scope, expiresAt) => this.consume(key, scope, expiresAt)
    })
  }

  consume(
    idempotencyKey: string,
    expectedScope: CodexResetCreditExpectedScope,
    automaticExpiresAt?: number
  ): Promise<CodexResetCreditConsumeResult> {
    if (this.ledger.error) {
      return Promise.reject(this.ledger.error)
    }
    // Reuse unresolved account attempts even when provider refresh changes the offer revision.
    const found = this.ledger.findAttemptFor(
      idempotencyKey,
      resetScopeKey(expectedScope),
      resetAccountScopeKey(expectedScope)
    )
    if (!found) {
      return this.startAttempt(
        idempotencyKey,
        expectedScope,
        this.ledger.createFresh(idempotencyKey, expectedScope),
        automaticExpiresAt
      )
    }
    const { idempotencyKey: attemptKey, attempt: existing } = found
    if (attemptKey === idempotencyKey && existing.scopeKey !== resetScopeKey(expectedScope)) {
      return Promise.reject(new Error('That idempotency key belongs to a different reset scope.'))
    }
    if (existing.state === 'settled' && existing.settledOutcome) {
      const outcome = existing.settledOutcome
      return this.dependencies.serializeMutation(async () => {
        const { rateLimits } = await this.validateScope(existing.expectedScope, {
          kind: 'settledReplay'
        })
        return {
          outcome,
          scope: existing.expectedScope,
          codex: await this.dependencies.getSnapshot(),
          rateLimits
        }
      })
    }
    if (isExpiredAutomaticCodexReset(attemptKey, existing.expectedScope)) {
      return Promise.reject(
        new Error('The automatic Codex reset expired before it could be verified.')
      )
    }
    if (existing.promise) {
      return existing.promise as Promise<CodexResetCreditConsumeResult>
    }
    // Keep the original key and scope so the provider sees one operation.
    return this.startAttempt(attemptKey, existing.expectedScope, existing, automaticExpiresAt)
  }

  async consumeCurrent(): Promise<CodexRateLimitResetResult> {
    if (this.ledger.error) {
      throw this.ledger.error
    }
    const initialRateLimits = await this.dependencies.rateLimits.getState()
    const initialTarget = { ...initialRateLimits.codexTarget }
    const initialSettings = this.dependencies.store.getSettings()
    const selectedAccountId = getSelectedCodexAccountIdForTarget(initialSettings, initialTarget)
    if (selectedAccountId) {
      const account = initialSettings.codexManagedAccounts.find(
        (candidate) => candidate.id === selectedAccountId
      )
      const pendingAttempt = account
        ? this.ledger.getPendingForAccount(initialTarget, account)
        : null
      const expectedScope =
        pendingAttempt?.expectedScope ??
        (account
          ? buildCodexResetCreditExpectedScope({
              target: initialTarget,
              account: this.dependencies.toSummary(account),
              limits: initialRateLimits.codex
            })
          : null)
      if (!expectedScope) {
        throw new Error('The managed Codex reset-credit offer is no longer available.')
      }
      // consume owns the mutation queue; entering it here first would deadlock.
      const result = await this.consume(
        pendingAttempt?.idempotencyKey ?? randomUUID(),
        expectedScope
      )
      if ('status' in result) {
        throw new Error('The Codex account or reset offer changed before reset.')
      }
      return { outcome: result.outcome, state: result.rateLimits }
    }

    return this.dependencies.serializeMutation(async () => {
      if (this.ledger.error) {
        throw this.ledger.error
      }
      const target = (await this.dependencies.rateLimits.getState()).codexTarget
      if (!sameTarget(target, initialTarget)) {
        throw new Error('The active Codex rate-limit target changed before reset.')
      }
      if (getSelectedCodexAccountIdForTarget(this.dependencies.store.getSettings(), target)) {
        throw new Error('The selected Codex account changed before reset.')
      }
      if (this.ledger.hasPendingForTarget(target)) {
        throw new Error('A previous reset attempt for this target still has an unknown outcome.')
      }
      const homeResolution = this.dependencies.runtimeHome.prepareForRateLimitFetch(target)
      // A skipped home cannot authorize spending a credit against system default (#STA-4422).
      if (homeResolution.kind === 'skip') {
        throw new ManagedCodexHomeTemporarilyUnavailableError()
      }
      return this.dependencies.rateLimits.consumeCodexRateLimitResetCredit({
        idempotencyKey: randomUUID(),
        target,
        codexHomePath: homeResolution.codexHomePath
      })
    })
  }

  discardForRemovedAccount(accountId: string): Promise<void> {
    return this.ledger.discardForRemovedAccount(accountId)
  }

  private startAttempt(
    idempotencyKey: string,
    expectedScope: CodexResetCreditExpectedScope,
    attempt: CodexResetCreditAttempt,
    automaticExpiresAt?: number
  ): Promise<CodexResetCreditConsumeResult> {
    const promise = this.dependencies.serializeMutation(
      async (): Promise<CodexResetCreditConsumeResult> => {
        if (this.ledger.error) {
          throw this.ledger.error
        }
        const isFresh = attempt.state === 'fresh'
        let validation: { managedHomePath: string; rateLimits: RateLimitState }
        try {
          validation = await this.validateScope(expectedScope, {
            kind: 'providerMutation',
            requireCurrentOffer: isFresh,
            automaticExpiresAt
          })
        } catch (error) {
          if (isFresh && error instanceof CodexResetCreditScopeRejection) {
            this.ledger.releaseFresh(idempotencyKey, attempt)
            return {
              status: 'rejectedBeforeProvider',
              retryDisposition: 'discardAttempt',
              reason: error.reason,
              scope: expectedScope,
              codex: await this.dependencies.getSnapshot(),
              rateLimits: error.rateLimits
            }
          }
          throw error
        }
        if (isFresh) {
          await this.ledger.markProviderPending(idempotencyKey, attempt)
        }
        const refused = new Error(
          'The automatic Codex reset is disabled, expired, or no longer available.'
        )
        const beforeDispatch =
          automaticExpiresAt === undefined
            ? undefined
            : () => {
                if (!this.canDispatchAutomaticReset(expectedScope, automaticExpiresAt)) {
                  throw refused
                }
              }
        let reset: CodexRateLimitResetResult
        try {
          reset = await this.dependencies.rateLimits.consumeCodexRateLimitResetCredit({
            idempotencyKey,
            target: expectedScope.target,
            codexHomePath: validation.managedHomePath,
            beforeDispatch
          })
        } catch (error) {
          if (error !== refused) {
            throw error
          }
          if (isFresh) {
            await this.ledger.discardBeforeProvider(idempotencyKey, attempt)
          }
          return {
            status: 'rejectedBeforeProvider',
            retryDisposition: 'discardAttempt',
            reason: 'offerUnavailable',
            scope: expectedScope,
            codex: await this.dependencies.getSnapshot(),
            rateLimits: validation.rateLimits
          }
        }
        const { outcome, state } = reset
        // Capture selection and usage before releasing the queue to the next account mutation.
        const result: CodexResetCreditConsumedResult = {
          outcome,
          scope: expectedScope,
          codex: await this.dependencies.getSnapshot(),
          rateLimits: state
        }
        await this.ledger.markSettled(idempotencyKey, attempt, outcome)
        return result
      }
    )
    attempt.promise = promise
    void promise.then(
      () => {
        attempt.promise = null
      },
      () => {
        attempt.promise = null
        if (attempt.state === 'fresh') {
          this.ledger.releaseFresh(idempotencyKey, attempt)
        }
      }
    )
    return promise
  }

  private canDispatchAutomaticReset(
    scope: CodexResetCreditExpectedScope,
    expiresAt: number
  ): boolean {
    const settings = this.dependencies.store.getSettings()
    return (
      expiresAt > Date.now() &&
      getSelectedCodexAccountIdForTarget(settings, scope.target) === scope.accountId &&
      settings.codexManagedAccounts.some(
        (account) =>
          account.id === scope.accountId &&
          account.updatedAt === scope.accountRevision &&
          account.autoUseExpiringReset === true
      )
    )
  }

  private async validateScope(
    expectedScope: CodexResetCreditExpectedScope,
    validation: CodexResetCreditScopeValidation
  ): Promise<{ managedHomePath: string; rateLimits: RateLimitState }> {
    return validateCodexResetCreditScope(expectedScope, validation, this.dependencies)
  }
}
