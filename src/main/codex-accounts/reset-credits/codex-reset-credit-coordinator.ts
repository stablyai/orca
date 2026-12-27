import { randomUUID } from 'node:crypto'
import type {
  CodexManagedAccount,
  CodexManagedAccountSummary,
  CodexRateLimitAccountsState
} from '../../../shared/agent-accounts/managed-account-types'
import {
  buildCodexResetCreditExpectedScope,
  findOfferedCodexResetCredit,
  getAnnouncedCodexResetCredit,
  type AnnouncedCodexResetCredit,
  type CodexResetCreditExpectedScope
} from '../../../shared/agent-accounts/codex/codex-reset-credit-scope'
import type {
  CodexRateLimitResetResult,
  RateLimitState,
  RateLimitRuntimeTarget
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import * as codec from '#shared/agent-accounts/account-cooldown-codec'
import { nextManagedSwitchState } from '../../providers/accounts/automatic-switch-source-recording'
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

function sameTarget(left: RateLimitRuntimeTarget, right: RateLimitRuntimeTarget): boolean {
  return left.runtime === right.runtime && left.wslDistro === right.wslDistro
}

// Naming an expired reset can only fail; without a name Codex picks one that is left.
function spendableCreditId(credit: AnnouncedCodexResetCredit | null): string | undefined {
  return credit && credit.expiresAt > Date.now() ? credit.id : undefined
}

type CodexResetCreditCoordinatorDependencies = {
  store: Store
  rateLimits: RateLimitService
  runtimeHome: CodexRuntimeHomeService
  managedHomePaths: CodexManagedHomePath
  serializeMutation: <T>(operation: () => Promise<T>) => Promise<T>
  getSnapshot: () => Promise<CodexRateLimitAccountsState>
  toSummary: (account: CodexManagedAccount) => CodexManagedAccountSummary
}

export class CodexResetCreditCoordinator {
  private readonly ledger: CodexResetCreditLedger

  constructor(private readonly dependencies: CodexResetCreditCoordinatorDependencies) {
    this.ledger = new CodexResetCreditLedger(dependencies.store.parts.codexResetCredits)
  }

  consume(
    idempotencyKey: string,
    expectedScope: CodexResetCreditExpectedScope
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
        this.ledger.createFresh(idempotencyKey, expectedScope)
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
    if (existing.promise) {
      return existing.promise as Promise<CodexResetCreditConsumeResult>
    }
    // Keep the original key and scope so the provider sees one operation.
    return this.startAttempt(attemptKey, existing.expectedScope, existing)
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
      const { codex, codexTarget: target } = await this.dependencies.rateLimits.getState()
      if (!sameTarget(target, initialTarget)) {
        throw new Error('The active Codex rate-limit target changed before reset.')
      }
      if (getSelectedCodexAccountIdForTarget(this.dependencies.store.getSettings(), target)) {
        throw new Error('The selected Codex account changed before reset.')
      }
      if (this.ledger.hasPendingForTarget(target)) {
        throw new Error('A previous reset attempt for this target still has an unknown outcome.')
      }
      const homeResolution = await this.dependencies.runtimeHome.prepareForRateLimitFetch(target)
      // A skipped home cannot authorize spending a credit against system default (#STA-4422).
      if (homeResolution.kind === 'skip') {
        throw new ManagedCodexHomeTemporarilyUnavailableError()
      }
      return this.dependencies.rateLimits.consumeCodexRateLimitResetCredit({
        idempotencyKey: randomUUID(),
        creditId: spendableCreditId(getAnnouncedCodexResetCredit(codex)),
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
    attempt: CodexResetCreditAttempt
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
            requireCurrentOffer: isFresh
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
        if (attempt.credit === undefined) {
          attempt.credit = findOfferedCodexResetCredit(
            expectedScope.offerRevision,
            validation.rateLimits.codex
          )
        }
        if (isFresh) {
          await this.ledger.markProviderPending(idempotencyKey, attempt)
        }
        const { outcome, state } =
          await this.dependencies.rateLimits.consumeCodexRateLimitResetCredit({
            idempotencyKey,
            creditId: spendableCreditId(attempt.credit),
            target: expectedScope.target,
            codexHomePath: validation.managedHomePath
          })
        // Capture selection and usage before releasing the queue to the next account mutation.
        const result: CodexResetCreditConsumedResult = {
          outcome,
          scope: expectedScope,
          codex: await this.dependencies.getSnapshot(),
          rateLimits: state
        }
        await this.ledger.markSettled(idempotencyKey, attempt, outcome)
        if (outcome === 'reset' && expectedScope.target.runtime === 'host') {
          const { store } = this.dependencies
          const settings = store.getSettings()
          const marks = codec.indexProviderCooldowns('codex', settings.accountCooldowns?.codex)
          const payer = codec.cooldownPayerMapKey({ kind: 'managed', id: expectedScope.accountId })
          const keys = marks.get(payer)?.map((m) => m.key)
          if (keys?.length) {
            const empty = codec.emptyCooldownUpdates()
            store.updateSettings(
              nextManagedSwitchState(settings, 'codex', empty, [], Date.now(), keys, true)
            )
          }
        }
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

  private async validateScope(
    expectedScope: CodexResetCreditExpectedScope,
    validation: CodexResetCreditScopeValidation
  ): Promise<{ managedHomePath: string; rateLimits: RateLimitState }> {
    return validateCodexResetCreditScope(expectedScope, validation, this.dependencies)
  }
}
