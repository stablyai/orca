import { matchesOutboundWebhookFilters } from '#shared/outbound-webhooks/outbound-webhook-filters'
import {
  OutboundWebhookError,
  type OutboundAgentEvent,
  type OutboundWebhookTestResult,
  type OutboundWebhookView
} from '#shared/outbound-webhooks/outbound-webhook-types'
import type {
  OutboundWebhookRegisterInput,
  OutboundWebhookUpdateInput
} from '#shared/rpc-contract/outbound-webhooks/outbound-webhooks-params'
import type { SecretStore } from '#shared/secure-storage/secret-store'
import {
  OutboundWebhookDeliveryEngine,
  type DeliveryDeviceAuthOutcome,
  type DeliveryTarget,
  type WebhookPostFn
} from './outbound-webhook-delivery'
import {
  executeWebhookDelete,
  executeWebhookList,
  executeWebhookReconcile,
  executeWebhookRegister,
  executeWebhookTest,
  executeWebhookUpdate,
  type WebhookOperationContext
} from './outbound-webhook-operations'
import {
  OutboundWebhookDiagnosticsTracker,
  commitAuthRejectionError,
  createCommitAuthHooks,
  toOutboundWebhookView
} from './outbound-webhook-records'
import { OutboundWebhookStore, type CommittedWebhookRecord } from './outbound-webhook-store'
import {
  readHostWebhookDestinationPolicy,
  type WebhookDestinationPolicy
} from './outbound-webhook-url-guard'

const DEFAULT_ATTEMPT_TIMEOUT_MS = 10_000
const MAX_STARTUP_PENDING_EVENTS = 64
const RECOVERY_RETRY_COOLDOWN_MS = 5_000

export type WebhookAuthSnapshotCheck = {
  generation: number
  statusFor: (deviceId: string) => DeliveryDeviceAuthOutcome
}

export type WebhookDeviceAuthProvider = {
  getRevision: () => number
  peekStatus: (deviceId: string) => DeliveryDeviceAuthOutcome
  readFreshSnapshot: () => Promise<WebhookAuthSnapshotCheck>
}

export type OutboundWebhookServiceOptions = {
  profileDirectory: string
  hostId: () => string
  policy?: () => WebhookDestinationPolicy
  postFn?: WebhookPostFn
  allowPlaintext?: boolean
  secretStore?: SecretStore
  now?: () => number
  attemptTimeoutMs?: number
}

type PendingUnsealEvent = {
  event: OutboundAgentEvent
  /** Maps subscription id -> generation observed when buffered so disabled/updated subscriptions never receive stale events. */
  targets: Map<string, number>
}

/** Manages outbound webhook subscriptions, authorization enforcement and non-blocking event delivery. */
export class OutboundWebhookService {
  private readonly store: OutboundWebhookStore
  private readonly delivery: OutboundWebhookDeliveryEngine
  private readonly diagnostics = new OutboundWebhookDiagnosticsTracker()
  private readonly policy: () => WebhookDestinationPolicy
  private readonly now: () => number
  private readonly attemptTimeoutMs: number
  private readonly shutdownAbort = new AbortController()
  /** Populated only after an async read-only auth check confirms revocation (never from sync memory peeks). */
  private readonly revokedFenceIds = new Set<string>()
  private readonly startupBuffer: OutboundAgentEvent[] = []
  private readonly unsealBuffer: PendingUnsealEvent[] = []
  private authRevision = 0
  private authProvider: WebhookDeviceAuthProvider = {
    getRevision: () => this.authRevision,
    peekStatus: () => 'indeterminate',
    readFreshSnapshot: async () => ({
      generation: this.authRevision,
      statusFor: () => 'indeterminate'
    })
  }
  private mutationQueue: Promise<void> = Promise.resolve()
  private loadPromise: Promise<void> | null = null
  private unsealRecoveryPromise: Promise<void> | null = null
  private lastLoadRecoveryAt = Number.NEGATIVE_INFINITY
  private lastUnsealRecoveryAt = Number.NEGATIVE_INFINITY
  private disposed = false

  constructor(private readonly options: OutboundWebhookServiceOptions) {
    this.policy = options.policy ?? readHostWebhookDestinationPolicy
    this.now = options.now ?? Date.now
    this.attemptTimeoutMs = options.attemptTimeoutMs ?? DEFAULT_ATTEMPT_TIMEOUT_MS
    this.store = new OutboundWebhookStore({
      profileDirectory: options.profileDirectory,
      allowPlaintext: options.allowPlaintext,
      secretStore: options.secretStore
    })
    this.delivery = new OutboundWebhookDeliveryEngine(
      this.policy,
      {
        resolveTarget: (id, gen, opts) => this.resolveDeliveryTarget(id, gen, opts),
        getAuthRevision: () => Math.max(this.authRevision, this.authProvider.getRevision()),
        peekDeviceStatus: (deviceId) => this.authProvider.peekStatus(deviceId),
        readFreshAuth: async () => {
          const snapshot = await this.authProvider.readFreshSnapshot()
          return {
            revision: Math.max(this.authRevision, snapshot.generation),
            statusFor: (deviceId) => {
              const outcome = snapshot.statusFor(deviceId)
              if (outcome === 'revoked') {
                this.triggerReconcile()
              }
              return outcome
            }
          }
        },
        onAttemptComplete: (id, gen, result) => {
          if (this.store.getSnapshot().get(id)?.generation === gen) {
            this.diagnostics.recordAttempt(id, gen, this.now(), result)
          }
        },
        onQueueDropped: (id, gen) => {
          if (this.store.getSnapshot().get(id)?.generation === gen) {
            this.diagnostics.recordDropped(id, gen)
          }
        }
      },
      options.postFn,
      this.now,
      this.attemptTimeoutMs
    )
  }

  hasPotentialRecipients(): boolean {
    if (this.disposed) {
      return false
    }
    if (!this.store.isLoaded()) {
      return this.store.isConfigured()
    }
    if (this.store.getLoadFailureCode() !== null || this.store.isAclDegraded()) {
      return (
        this.store.isConfigured() &&
        (this.loadPromise !== null ||
          this.now() - this.lastLoadRecoveryAt >= RECOVERY_RETRY_COOLDOWN_MS)
      )
    }
    for (const r of this.store.getSnapshot().values()) {
      if (r.enabled && !r.revoked && !this.revokedFenceIds.has(r.id)) {
        return true
      }
    }
    return false
  }

  setDeviceAuthorizer(provider: WebhookDeviceAuthProvider): void {
    this.authProvider = provider
    this.authRevision = Math.max(this.authRevision, provider.getRevision())
  }

  start(): Promise<void> {
    return this.ensureLoaded()
  }

  dispatchEvent(event: OutboundAgentEvent): void {
    if (this.disposed) {
      return
    }
    if (
      !this.store.isLoaded() ||
      this.store.getLoadFailureCode() !== null ||
      this.store.isAclDegraded()
    ) {
      if (!this.store.isConfigured()) {
        return
      }
      const isInitialLoad = !this.store.isLoaded()
      const canRetry =
        isInitialLoad ||
        this.loadPromise !== null ||
        this.now() - this.lastLoadRecoveryAt >= RECOVERY_RETRY_COOLDOWN_MS
      if (!canRetry) {
        return
      }
      if (this.startupBuffer.length >= MAX_STARTUP_PENDING_EVENTS) {
        this.startupBuffer.shift()
      }
      this.startupBuffer.push(event)
      if (!this.loadPromise) {
        if (!isInitialLoad) {
          this.lastLoadRecoveryAt = this.now()
        }
        void this.ensureLoaded()
      }
      return
    }
    this.enqueueMatching(event)
  }

  notePairingStateChanged(nextRevision: number): void {
    this.authRevision = Math.max(this.authRevision, nextRevision)
    // Cancel in-flight work immediately; irreversible revocation fencing waits for async disk confirmation.
    const cancelReason = (deviceId: string): string | null => {
      const status = this.authProvider.peekStatus(deviceId)
      return status === 'revoked'
        ? 'device_revoked'
        : status === 'indeterminate'
          ? 'auth_unavailable'
          : null
    }
    for (const record of this.store.getSnapshot().values()) {
      const reason = record.createdByDeviceId ? cancelReason(record.createdByDeviceId) : null
      if (reason) {
        this.delivery.cancelSubscription(record.id, reason)
      }
    }
    this.delivery.cancelTestsMatching(cancelReason)
  }

  register(
    input: OutboundWebhookRegisterInput,
    createdByDeviceId: string | null
  ): Promise<{ webhook: OutboundWebhookView; generatedSecret?: string }> {
    return executeWebhookRegister(this.operationContext(), input, createdByDeviceId)
  }

  list(
    includeDisabled = true,
    callerDeviceId: string | null = null
  ): Promise<OutboundWebhookView[]> {
    return executeWebhookList(this.operationContext(), includeDisabled, callerDeviceId)
  }

  update(
    input: OutboundWebhookUpdateInput,
    callerDeviceId: string | null
  ): Promise<{ webhook: OutboundWebhookView; generatedSecret?: string }> {
    return executeWebhookUpdate(this.operationContext(), input, callerDeviceId)
  }

  delete(id: string, callerDeviceId: string | null = null): Promise<boolean> {
    return executeWebhookDelete(this.operationContext(), id, callerDeviceId)
  }

  test(id: string, callerDeviceId: string | null = null): Promise<OutboundWebhookTestResult> {
    return executeWebhookTest(this.operationContext(), id, callerDeviceId)
  }

  reconcileDeviceAccess(): Promise<void> {
    return executeWebhookReconcile(this.operationContext())
  }

  dispose(): void {
    this.disposed = true
    this.shutdownAbort.abort('disposed')
    this.startupBuffer.length = 0
    this.unsealBuffer.length = 0
    this.delivery.dispose()
  }

  private operationContext(): WebhookOperationContext {
    return {
      store: this.store,
      delivery: this.delivery,
      policy: this.policy,
      now: this.now,
      hostId: this.options.hostId,
      attemptTimeoutMs: this.attemptTimeoutMs,
      shutdownSignal: this.shutdownAbort.signal,
      ensureLoaded: () => this.ensureLoaded(),
      loadOnceInsideLock: () => this.loadOnceInsideLock(),
      withMutationLock: (run) => this.withMutationLock(run),
      isDisposed: () => this.disposed,
      assertNotDisposed: () => this.assertNotDisposed(),
      assertDeviceAuthorized: (deviceId) => this.assertDeviceAuthorized(deviceId),
      readFreshSnapshot: () => this.authProvider.readFreshSnapshot(),
      markConfirmedRevoked: (id) => this.markConfirmedRevoked(id),
      onDeleted: (id) => {
        this.delivery.cancelSubscription(id)
        this.diagnostics.delete(id)
        this.revokedFenceIds.delete(id)
      },
      triggerReconcile: () => this.triggerReconcile(),
      runLockedMutation: (callerDeviceId, work) => this.runLockedMutation(callerDeviceId, work),
      commit: (next, requiredDeviceIds, expectedAuthRevision, onPublished) =>
        this.commit(next, requiredDeviceIds, expectedAuthRevision, onPublished),
      isRevokedFenced: (id) => this.revokedFenceIds.has(id),
      viewOf: (record, authStatus) => this.viewOf(record, authStatus)
    }
  }

  private markConfirmedRevoked(id: string): void {
    this.revokedFenceIds.add(id)
    this.delivery.cancelSubscription(id, 'device_revoked')
  }

  private resolveDeliveryTarget(
    id: string,
    expectedGeneration: number,
    opts?: { allowManuallyDisabled?: boolean }
  ): DeliveryTarget | null {
    if (this.disposed || this.store.getLoadFailureCode() !== null || this.store.isAclDegraded()) {
      return null
    }
    const r = this.store.getSnapshot().get(id)
    if (
      !r ||
      r.generation !== expectedGeneration ||
      r.revoked ||
      this.revokedFenceIds.has(r.id) ||
      r.url === null ||
      r.secret === null ||
      (!opts?.allowManuallyDisabled && !r.enabled)
    ) {
      return null
    }
    return { url: r.url, secret: r.secret, createdByDeviceId: r.createdByDeviceId }
  }

  private ensureLoaded(): Promise<void> {
    if (
      this.store.isLoaded() &&
      this.store.getLoadFailureCode() === null &&
      !this.store.isAclDegraded()
    ) {
      return Promise.resolve()
    }
    if (!this.loadPromise) {
      const run = this.withMutationLock(() => this.loadOnceInsideLock()).finally(() => {
        if (this.loadPromise === run) {
          this.loadPromise = null
        }
      })
      this.loadPromise = run
    }
    return this.loadPromise
  }

  private async loadOnceInsideLock(): Promise<void> {
    if (
      this.store.isLoaded() &&
      this.store.getLoadFailureCode() === null &&
      !this.store.isAclDegraded()
    ) {
      return
    }
    await this.store.load()
    const buffered = this.startupBuffer.splice(0)
    if (!this.disposed && this.store.getLoadFailureCode() === null && !this.store.isAclDegraded()) {
      for (const event of buffered) {
        this.enqueueMatching(event)
      }
    }
  }

  private enqueueMatching(
    event: OutboundAgentEvent,
    pinnedTargets?: ReadonlyMap<string, number>
  ): void {
    const rawBody = JSON.stringify(event)
    const missingUnsealTargets = new Map<string, number>()
    for (const r of this.store.getSnapshot().values()) {
      if (pinnedTargets) {
        const expectedGeneration = pinnedTargets.get(r.id)
        if (expectedGeneration === undefined || r.generation !== expectedGeneration) {
          continue
        }
      }
      if (!r.enabled || r.revoked || this.revokedFenceIds.has(r.id)) {
        continue
      }
      if (!r.events.includes(event.type) || !matchesOutboundWebhookFilters(r.filters, event)) {
        continue
      }
      if (r.url === null || r.secret === null) {
        if (!pinnedTargets) {
          missingUnsealTargets.set(r.id, r.generation)
        }
        continue
      }
      this.delivery.enqueue(r.id, r.generation, event.eventId, rawBody)
    }
    if (missingUnsealTargets.size > 0) {
      this.scheduleUnsealRecovery(event, missingUnsealTargets)
    }
  }

  private scheduleUnsealRecovery(event: OutboundAgentEvent, targets: Map<string, number>): void {
    if (
      this.unsealRecoveryPromise === null &&
      this.now() - this.lastUnsealRecoveryAt < RECOVERY_RETRY_COOLDOWN_MS
    ) {
      return
    }
    if (this.unsealBuffer.length >= MAX_STARTUP_PENDING_EVENTS) {
      this.unsealBuffer.shift()
    }
    this.unsealBuffer.push({ event, targets })
    if (this.unsealRecoveryPromise) {
      return
    }
    this.lastUnsealRecoveryAt = this.now()
    const idsToRetry = [...this.store.getSnapshot().values()]
      .filter(
        (r) =>
          r.enabled &&
          !r.revoked &&
          !this.revokedFenceIds.has(r.id) &&
          (r.url === null || r.secret === null)
      )
      .map((r) => r.id)
    const run = this.store
      .retryUnsealMissing(idsToRetry)
      .catch(() => undefined)
      .finally(() => {
        if (this.unsealRecoveryPromise === run) {
          this.unsealRecoveryPromise = null
        }
        const pending = this.unsealBuffer.splice(0)
        if (
          !this.disposed &&
          this.store.getLoadFailureCode() === null &&
          !this.store.isAclDegraded()
        ) {
          for (const item of pending) {
            this.enqueueMatching(item.event, item.targets)
          }
        }
      })
    this.unsealRecoveryPromise = run
  }

  private async assertDeviceAuthorized(deviceId: string): Promise<number> {
    const snapshot = await this.authProvider.readFreshSnapshot()
    const outcome = snapshot.statusFor(deviceId)
    if (outcome === 'authorized') {
      return Math.max(this.authRevision, snapshot.generation)
    }
    if (outcome === 'revoked') {
      this.triggerReconcile()
    }
    throw commitAuthRejectionError([deviceId], () => outcome, outcome)
  }

  private async commit(
    nextSnapshot: ReadonlyMap<string, CommittedWebhookRecord>,
    requiredDeviceIds: readonly string[],
    expectedAuthRevision: number,
    onPublished?: () => void
  ): Promise<void> {
    const authHooks = createCommitAuthHooks({
      requiredDeviceIds,
      expectedAuthRevision,
      isDisposed: () => this.disposed,
      getAuthRevision: () => this.authRevision,
      getProviderRevision: () => this.authProvider.getRevision(),
      peekStatus: (id) => this.authProvider.peekStatus(id),
      readFreshSnapshot: () => this.authProvider.readFreshSnapshot(),
      onRevoked: () => this.triggerReconcile()
    })
    const published = await this.store.commitSnapshot(nextSnapshot, { ...authHooks, onPublished })
    if (!published) {
      this.assertNotDisposed()
      throw commitAuthRejectionError(requiredDeviceIds, (id) => this.authProvider.peekStatus(id))
    }
  }

  private runLockedMutation<T>(
    callerDeviceId: string | null,
    work: (authRevision: number) => Promise<T>
  ): Promise<T> {
    return this.withMutationLock(async () => {
      this.assertNotDisposed()
      await this.loadOnceInsideLock()
      this.store.assertWritable()
      const authRevision = callerDeviceId
        ? await this.assertDeviceAuthorized(callerDeviceId)
        : Math.max(this.authRevision, this.authProvider.getRevision())
      return await work(authRevision)
    })
  }

  private viewOf(
    record: CommittedWebhookRecord,
    authStatus: DeliveryDeviceAuthOutcome
  ): OutboundWebhookView {
    return toOutboundWebhookView({
      record,
      authStatus,
      revokedFenced: this.revokedFenceIds.has(record.id),
      aclDegraded: this.store.isAclDegraded(),
      diagnostics: this.diagnostics.get(record.id, record.generation)
    })
  }

  private triggerReconcile(): void {
    void this.reconcileDeviceAccess().catch((error) =>
      console.warn('[outbound-webhooks] Background device reconciliation failed:', error)
    )
  }

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new OutboundWebhookError('service_disposed', 'Outbound webhook service is shut down')
    }
  }

  private withMutationLock<T>(run: () => Promise<T>): Promise<T> {
    const next = this.mutationQueue.then(run, run)
    this.mutationQueue = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }
}
