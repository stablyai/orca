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
  executeWebhookRegister,
  executeWebhookTest,
  executeWebhookUpdate,
  type WebhookOperationContext
} from './outbound-webhook-operations'
import {
  OutboundWebhookDiagnosticsTracker,
  commitAuthRejectionError,
  planRevokedSubscriptions,
  toOutboundWebhookView
} from './outbound-webhook-records'
import { OutboundWebhookStore, type CommittedWebhookRecord } from './outbound-webhook-store'
import {
  readHostWebhookDestinationPolicy,
  type WebhookDestinationPolicy
} from './outbound-webhook-url-guard'

const DEFAULT_ATTEMPT_TIMEOUT_MS = 10_000
const MAX_STARTUP_PENDING_EVENTS = 64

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

/** Manages outbound webhook subscriptions, authorization enforcement and non-blocking event delivery. */
export class OutboundWebhookService {
  private readonly store: OutboundWebhookStore
  private readonly delivery: OutboundWebhookDeliveryEngine
  private readonly diagnostics = new OutboundWebhookDiagnosticsTracker()
  private readonly policy: () => WebhookDestinationPolicy
  private readonly now: () => number
  private readonly attemptTimeoutMs: number
  private readonly shutdownAbort = new AbortController()
  private readonly revokedFenceIds = new Set<string>()
  private readonly startupBuffer: OutboundAgentEvent[] = []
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
    if (this.disposed || this.store.getLoadFailureCode() !== null || this.store.isAclDegraded()) {
      return false
    }
    if (!this.store.isLoaded()) {
      return this.store.isConfigured()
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
    if (this.disposed || this.store.getLoadFailureCode() !== null || this.store.isAclDegraded()) {
      return
    }
    if (!this.store.isLoaded()) {
      if (!this.store.isConfigured()) {
        return
      }
      if (this.startupBuffer.length >= MAX_STARTUP_PENDING_EVENTS) {
        this.startupBuffer.shift()
      }
      this.startupBuffer.push(event)
      void this.ensureLoaded()
      return
    }
    this.enqueueMatching(event)
  }

  notePairingStateChanged(nextRevision: number): void {
    this.authRevision = Math.max(this.authRevision, nextRevision)
    for (const record of this.store.getSnapshot().values()) {
      if (!record.createdByDeviceId) {
        continue
      }
      const status = this.authProvider.peekStatus(record.createdByDeviceId)
      if (status === 'revoked') {
        this.revokedFenceIds.add(record.id)
        this.delivery.cancelSubscription(record.id, 'device_revoked')
      } else if (status === 'indeterminate') {
        this.delivery.cancelSubscription(record.id, 'auth_unavailable')
      }
    }
    this.delivery.cancelTestsMatching((callerDeviceId) => {
      const status = this.authProvider.peekStatus(callerDeviceId)
      return status === 'revoked'
        ? 'device_revoked'
        : status === 'indeterminate'
          ? 'auth_unavailable'
          : null
    })
  }

  register(
    input: OutboundWebhookRegisterInput,
    createdByDeviceId: string | null
  ): Promise<{ webhook: OutboundWebhookView; generatedSecret?: string }> {
    return executeWebhookRegister(this.operationContext(), input, createdByDeviceId)
  }

  async list(includeDisabled = true): Promise<OutboundWebhookView[]> {
    await this.ensureLoaded()
    this.store.assertReadable()
    const unsealIds = includeDisabled
      ? undefined
      : [...this.store.getSnapshot().values()]
          .filter((r) => r.enabled && !r.revoked && !this.revokedFenceIds.has(r.id))
          .map((r) => r.id)
    await this.store.retryUnsealMissing(unsealIds)
    const records = [...this.store.getSnapshot().values()]
    const hasPaired = records.some(
      (r) => r.createdByDeviceId !== null && (includeDisabled || (r.enabled && !r.revoked))
    )
    const authSnapshot = hasPaired ? await this.authProvider.readFreshSnapshot() : null
    let needsReconcile = false
    const views = records.map((record) => {
      const authStatus: DeliveryDeviceAuthOutcome =
        record.createdByDeviceId === null
          ? 'authorized'
          : authSnapshot
            ? authSnapshot.statusFor(record.createdByDeviceId)
            : this.authProvider.peekStatus(record.createdByDeviceId)
      if (authStatus === 'revoked' && !record.revoked) {
        needsReconcile = true
      }
      return this.viewOf(record, authStatus)
    })
    if (needsReconcile) {
      this.triggerReconcile()
    }
    return includeDisabled ? views : views.filter((view) => view.enabled)
  }

  update(
    input: OutboundWebhookUpdateInput,
    callerDeviceId: string | null
  ): Promise<{ webhook: OutboundWebhookView; generatedSecret?: string }> {
    return executeWebhookUpdate(this.operationContext(), input, callerDeviceId)
  }

  async delete(id: string, callerDeviceId: string | null = null): Promise<boolean> {
    this.assertNotDisposed()
    await this.ensureLoaded()
    return this.runLockedMutation(callerDeviceId, async (authRevision) => {
      const snapshot = this.store.getSnapshot()
      if (!snapshot.has(id)) {
        return false
      }
      const next = new Map(snapshot)
      next.delete(id)
      await this.commit(next, callerDeviceId ? [callerDeviceId] : [], authRevision, () => {
        this.delivery.cancelSubscription(id)
        this.diagnostics.delete(id)
        this.revokedFenceIds.delete(id)
      })
      return true
    })
  }

  test(id: string, callerDeviceId: string | null = null): Promise<OutboundWebhookTestResult> {
    return executeWebhookTest(this.operationContext(), id, callerDeviceId)
  }

  reconcileDeviceAccess(_expectedAuthGeneration?: number): Promise<void> {
    if (this.disposed) {
      return Promise.resolve()
    }
    return this.withMutationLock(async () => {
      if (this.disposed) {
        return
      }
      await this.loadOnceInsideLock()
      if (this.store.getLoadFailureCode() !== null) {
        return
      }
      const auth = await this.authProvider.readFreshSnapshot()
      const { revokedIds, nextSnapshot } = planRevokedSubscriptions({
        snapshot: this.store.getSnapshot(),
        statusFor: auth.statusFor,
        timestamp: this.now(),
        nextGeneration: this.store.peekNextGeneration()
      })
      for (const id of revokedIds) {
        this.revokedFenceIds.add(id)
        this.delivery.cancelSubscription(id, 'device_revoked')
      }
      if (!nextSnapshot || this.store.isAclDegraded()) {
        return
      }
      await this.commit(nextSnapshot, [], auth.generation).catch((error) => {
        if (!(error instanceof OutboundWebhookError && error.code === 'service_disposed')) {
          console.warn('[outbound-webhooks] Failed to persist revocation reconciliation:', error)
        }
      })
    })
  }

  dispose(): void {
    this.disposed = true
    this.shutdownAbort.abort('disposed')
    this.startupBuffer.length = 0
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
      assertNotDisposed: () => this.assertNotDisposed(),
      assertDeviceAuthorized: (deviceId) => this.assertDeviceAuthorized(deviceId),
      readFreshAuthStatus: async (deviceId) =>
        (await this.authProvider.readFreshSnapshot()).statusFor(deviceId),
      runLockedMutation: (callerDeviceId, work) => this.runLockedMutation(callerDeviceId, work),
      commit: (next, requiredDeviceIds, expectedAuthRevision, onPublished) =>
        this.commit(next, requiredDeviceIds, expectedAuthRevision, onPublished),
      isRevokedFenced: (id) => this.revokedFenceIds.has(id),
      viewOf: (record, authStatus) => this.viewOf(record, authStatus)
    }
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
    return {
      generation: r.generation,
      url: r.url,
      secret: r.secret,
      createdByDeviceId: r.createdByDeviceId
    }
  }

  private ensureLoaded(): Promise<void> {
    if (this.store.isLoaded() && this.store.getLoadFailureCode() === null) {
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
    if (this.store.isLoaded() && this.store.getLoadFailureCode() === null) {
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

  private enqueueMatching(event: OutboundAgentEvent): void {
    const rawBody = JSON.stringify(event)
    for (const r of this.store.getSnapshot().values()) {
      if (
        !r.enabled ||
        r.revoked ||
        this.revokedFenceIds.has(r.id) ||
        r.url === null ||
        r.secret === null
      ) {
        continue
      }
      if (r.events.includes(event.type) && matchesOutboundWebhookFilters(r.filters, event)) {
        this.delivery.enqueue(r.id, r.generation, event.eventId, rawBody)
      }
    }
  }

  private async assertDeviceAuthorized(deviceId: string): Promise<number> {
    const snapshot = await this.authProvider.readFreshSnapshot()
    const outcome = snapshot.statusFor(deviceId)
    if (outcome === 'authorized') {
      return Math.max(this.authRevision, snapshot.generation)
    }
    if (outcome === 'revoked') {
      this.triggerReconcile()
      throw new OutboundWebhookError(
        'device_revoked',
        'Paired device is not authorized for outbound webhooks'
      )
    }
    throw new OutboundWebhookError(
      'pairing_unavailable',
      'Could not verify paired device authorization right now'
    )
  }

  private async commit(
    nextSnapshot: ReadonlyMap<string, CommittedWebhookRecord>,
    requiredDeviceIds: readonly string[],
    expectedAuthRevision: number,
    onPublished?: () => void
  ): Promise<void> {
    const published = await this.store.commitSnapshot(nextSnapshot, {
      shouldPublish: () =>
        !this.disposed &&
        (requiredDeviceIds.length === 0 ||
          (Math.max(this.authRevision, this.authProvider.getRevision()) === expectedAuthRevision &&
            requiredDeviceIds.every((id) => this.authProvider.peekStatus(id) === 'authorized'))),
      onPublished
    })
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
