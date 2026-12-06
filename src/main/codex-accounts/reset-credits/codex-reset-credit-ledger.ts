import { automaticResetReadingAt } from './codex-automatic-reset-attempt-key'
import type { CodexManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import type {
  CodexResetCreditAttemptLedger,
  DurableCodexResetCreditAttempt
} from '../../../shared/agent-accounts/codex/codex-reset-credit-attempt-ledger'
import type { CodexResetCreditExpectedScope } from '../../../shared/agent-accounts/codex/codex-reset-credit-scope'
import type {
  CodexRateLimitResetOutcome,
  RateLimitRuntimeTarget
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { Store } from '../../persistence/loading-store/store'
import { profileStateWriterFailureOutcome } from '../../persistence/profile-state/writer/profile-state-writer-errors'
import { isExpiredAutomaticCodexReset } from './codex-reset-credit-auto-use'

export type CodexResetCreditAttempt = {
  expectedScope: CodexResetCreditExpectedScope
  scopeKey: string
  accountScopeKey: string
  state: 'fresh' | 'providerPending' | 'settled'
  promise: Promise<unknown> | null
  settledOutcome: CodexRateLimitResetOutcome | null
}

export function resetScopeKey(scope: CodexResetCreditExpectedScope): string {
  return JSON.stringify([
    scope.target.runtime,
    scope.target.wslDistro,
    scope.accountId,
    scope.accountRevision,
    scope.offerRevision
  ])
}

export function resetAccountScopeKey(
  scope: Pick<CodexResetCreditExpectedScope, 'target' | 'accountId' | 'accountRevision'>
): string {
  return JSON.stringify([
    scope.target.runtime,
    scope.target.wslDistro,
    scope.accountId,
    scope.accountRevision
  ])
}

export class CodexResetCreditLedger {
  private readonly attemptsByKey = new Map<string, CodexResetCreditAttempt>()
  private readonly attemptKeyByOffer = new Map<string, string>()
  private readonly unresolvedKeyByAccountScope = new Map<string, string>()
  private durableLedger: CodexResetCreditAttemptLedger | null = null
  private stateError: Error | null = null
  private mutationQueue: Promise<void> = Promise.resolve()

  constructor(
    private readonly store: Pick<
      Store,
      'getCodexResetCreditAttemptLedger' | 'replaceCodexResetCreditAttemptLedgerAndFlush'
    >
  ) {
    this.hydrate()
  }

  get error(): Error | null {
    return this.stateError
  }

  get(idempotencyKey: string): CodexResetCreditAttempt | undefined {
    return this.attemptsByKey.get(idempotencyKey)
  }

  findAttemptFor(
    idempotencyKey: string,
    scopeKey: string,
    accountScopeKey: string
  ): { idempotencyKey: string; attempt: CodexResetCreditAttempt } | null {
    for (const key of [
      idempotencyKey,
      this.attemptKeyByOffer.get(scopeKey),
      this.getUnresolvedKey(accountScopeKey)
    ]) {
      const attempt = key === undefined ? undefined : this.attemptsByKey.get(key)
      if (key !== undefined && attempt) {
        return { idempotencyKey: key, attempt }
      }
    }
    return null
  }

  getUnresolvedKey(accountScopeKey: string): string | undefined {
    const key = this.unresolvedKeyByAccountScope.get(accountScopeKey)
    const attempt = key ? this.attemptsByKey.get(key) : undefined
    return key && attempt && isExpiredAutomaticCodexReset(key, attempt.expectedScope)
      ? undefined
      : key
  }

  createFresh(
    idempotencyKey: string,
    expectedScope: CodexResetCreditExpectedScope
  ): CodexResetCreditAttempt {
    const attempt: CodexResetCreditAttempt = {
      expectedScope,
      scopeKey: resetScopeKey(expectedScope),
      accountScopeKey: resetAccountScopeKey(expectedScope),
      state: 'fresh',
      promise: null,
      settledOutcome: null
    }
    this.attemptsByKey.set(idempotencyKey, attempt)
    this.attemptKeyByOffer.set(attempt.scopeKey, idempotencyKey)
    return attempt
  }

  getPendingForAccount(
    target: RateLimitRuntimeTarget,
    account: CodexManagedAccount
  ): { idempotencyKey: string; expectedScope: CodexResetCreditExpectedScope } | null {
    const accountScopeKey = resetAccountScopeKey({
      target,
      accountId: account.id,
      accountRevision: account.updatedAt
    })
    const idempotencyKey = this.getUnresolvedKey(accountScopeKey)
    if (!idempotencyKey) {
      return null
    }
    const attempt = this.attemptsByKey.get(idempotencyKey)
    if (attempt?.state !== 'providerPending') {
      throw new Error('Codex reset-credit attempt state is inconsistent.')
    }
    // Resolve unknown provider outcomes with the original key to avoid another spend.
    return { idempotencyKey, expectedScope: attempt.expectedScope }
  }

  hasRecentReset(
    target: RateLimitRuntimeTarget,
    account: CodexManagedAccount,
    now: number
  ): boolean {
    const scope = resetAccountScopeKey({
      target,
      accountId: account.id,
      accountRevision: account.updatedAt
    })
    return [...this.attemptsByKey].some(([, attempt]) => {
      const at = automaticResetReadingAt(attempt.expectedScope)
      return (
        attempt.accountScopeKey === scope &&
        attempt.state === 'settled' &&
        (attempt.settledOutcome === 'reset' || attempt.settledOutcome === 'alreadyRedeemed') &&
        at !== null &&
        now - at < 120_000
      )
    })
  }

  hasPendingForTarget(target: RateLimitRuntimeTarget): boolean {
    return [...this.attemptsByKey].some(
      ([key, attempt]) =>
        attempt.state === 'providerPending' &&
        !isExpiredAutomaticCodexReset(key, attempt.expectedScope) &&
        attempt.expectedScope.target.runtime === target.runtime &&
        attempt.expectedScope.target.wslDistro === target.wslDistro
    )
  }

  markProviderPending(idempotencyKey: string, attempt: CodexResetCreditAttempt): Promise<void> {
    return this.serializeMutation(async () => {
      await this.persist({
        idempotencyKey,
        expectedScope: attempt.expectedScope,
        state: 'providerPending'
      })
      attempt.state = 'providerPending'
      this.unresolvedKeyByAccountScope.set(attempt.accountScopeKey, idempotencyKey)
    })
  }

  markSettled(
    idempotencyKey: string,
    attempt: CodexResetCreditAttempt,
    outcome: CodexRateLimitResetOutcome
  ): Promise<void> {
    return this.serializeMutation(async () => {
      await this.persist({
        idempotencyKey,
        expectedScope: attempt.expectedScope,
        state: 'settled',
        outcome
      })
      attempt.state = 'settled'
      attempt.settledOutcome = outcome
      if (this.unresolvedKeyByAccountScope.get(attempt.accountScopeKey) === idempotencyKey) {
        this.unresolvedKeyByAccountScope.delete(attempt.accountScopeKey)
      }
    })
  }

  releaseFresh(idempotencyKey: string, attempt: CodexResetCreditAttempt): void {
    if (attempt.state !== 'fresh' || this.stateError) {
      return
    }
    this.attemptsByKey.delete(idempotencyKey)
    if (this.attemptKeyByOffer.get(attempt.scopeKey) === idempotencyKey) {
      this.attemptKeyByOffer.delete(attempt.scopeKey)
    }
  }

  // Removed accounts cannot validate retries; discard orphan attempts so they cannot block target resets.
  discardForRemovedAccount(accountId: string): Promise<void> {
    return this.serializeMutation(() =>
      this.discardAttempts(
        [...this.attemptsByKey].filter(
          ([, attempt]) => attempt.expectedScope.accountId === accountId
        )
      )
    )
  }

  discardBeforeProvider(idempotencyKey: string, attempt: CodexResetCreditAttempt): Promise<void> {
    return this.serializeMutation(() => this.discardAttempts([[idempotencyKey, attempt]]))
  }

  private async discardAttempts(staleAttempts: [string, CodexResetCreditAttempt][]): Promise<void> {
    if (staleAttempts.length === 0) {
      return
    }
    const staleKeySet = new Set(staleAttempts.map(([idempotencyKey]) => idempotencyKey))
    if (this.durableLedger) {
      const attempts = this.durableLedger.attempts.filter(
        (attempt) => !staleKeySet.has(attempt.idempotencyKey)
      )
      if (attempts.length !== this.durableLedger.attempts.length) {
        const nextLedger: CodexResetCreditAttemptLedger = { version: 1, attempts }
        // Persist first so failed flushes leave memory guards aligned with the ledger reloaded on restart.
        await this.store.replaceCodexResetCreditAttemptLedgerAndFlush(nextLedger)
        this.durableLedger = structuredClone(nextLedger)
      }
    }
    for (const [idempotencyKey, attempt] of staleAttempts) {
      this.attemptsByKey.delete(idempotencyKey)
      if (this.attemptKeyByOffer.get(attempt.scopeKey) === idempotencyKey) {
        this.attemptKeyByOffer.delete(attempt.scopeKey)
      }
      if (this.unresolvedKeyByAccountScope.get(attempt.accountScopeKey) === idempotencyKey) {
        this.unresolvedKeyByAccountScope.delete(attempt.accountScopeKey)
      }
    }
  }

  private hydrate(): void {
    try {
      const ledger = this.store.getCodexResetCreditAttemptLedger()
      this.durableLedger = ledger
      for (const durable of ledger.attempts) {
        const attempt: CodexResetCreditAttempt = {
          expectedScope: durable.expectedScope,
          scopeKey: resetScopeKey(durable.expectedScope),
          accountScopeKey: resetAccountScopeKey(durable.expectedScope),
          state: durable.state,
          promise: null,
          settledOutcome: durable.state === 'settled' ? durable.outcome : null
        }
        this.attemptsByKey.set(durable.idempotencyKey, attempt)
        this.attemptKeyByOffer.set(attempt.scopeKey, durable.idempotencyKey)
        if (durable.state === 'providerPending') {
          this.unresolvedKeyByAccountScope.set(attempt.accountScopeKey, durable.idempotencyKey)
        }
      }
    } catch (error) {
      this.stateError =
        error instanceof Error ? error : new Error('Codex reset-credit attempt ledger is corrupt')
    }
  }

  private serializeMutation(operation: () => Promise<void>): Promise<void> {
    const next = this.mutationQueue.then(async () => {
      if (this.stateError) {
        throw this.stateError
      }
      try {
        await operation()
      } catch (error) {
        if (profileStateWriterFailureOutcome(error) === 'indeterminate') {
          this.stateError = new Error('Codex reset-credit attempt durability is unknown', {
            cause: error
          })
        }
        throw error
      }
    })
    this.mutationQueue = next.catch(() => {})
    return next
  }

  private async persist(nextAttempt: DurableCodexResetCreditAttempt): Promise<void> {
    if (!this.durableLedger) {
      throw this.stateError ?? new Error('Codex reset-credit attempt ledger is unavailable')
    }
    const accountScope = resetAccountScopeKey(nextAttempt.expectedScope)
    const pendingKey = this.unresolvedKeyByAccountScope.get(accountScope)
    const expiredKey =
      nextAttempt.state === 'providerPending' &&
      pendingKey !== nextAttempt.idempotencyKey &&
      !this.getUnresolvedKey(accountScope)
        ? pendingKey
        : undefined
    // Expired automatic attempts cannot safely be replayed against a later offer.
    const attempts = this.durableLedger.attempts.filter(
      (attempt) => attempt.idempotencyKey !== expiredKey
    )
    const index = attempts.findIndex(
      (attempt) => attempt.idempotencyKey === nextAttempt.idempotencyKey
    )
    if (index === -1) {
      attempts.push(nextAttempt)
    } else {
      attempts[index] = nextAttempt
    }
    const nextLedger: CodexResetCreditAttemptLedger = { version: 1, attempts }
    await this.store.replaceCodexResetCreditAttemptLedgerAndFlush(nextLedger)
    this.durableLedger = structuredClone(nextLedger)
  }
}
