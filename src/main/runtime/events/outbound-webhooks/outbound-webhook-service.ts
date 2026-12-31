import type {
  OutboundAgentEvent,
  OutboundWebhookTestResult,
  OutboundWebhookView
} from '#shared/outbound-webhooks/outbound-webhook-types'
import type {
  OutboundWebhookRegisterInput,
  OutboundWebhookUpdateInput
} from '#shared/rpc-contract/outbound-webhooks/outbound-webhooks-params'
import type { SecretStore } from '#shared/secure-storage/secret-store'
import {
  OutboundWebhookAuthGate,
  type WebhookAuthSnapshotCheck,
  type WebhookDeviceAuthProvider,
  type WebhookDeviceAuthReader
} from './outbound-webhook-auth'
import { OutboundWebhookDeliveryEngine, type WebhookPostFn } from './outbound-webhook-delivery'
import { OutboundWebhookDiagnosticsTracker } from './outbound-webhook-diagnostics'
import {
  buildSyntheticTestEvent,
  collectMatchingSubscriptions,
  findCommittedIdempotentRecord,
  OutboundWebhookRegistrationGate,
  planRegisteredWebhook,
  planUpdatedWebhook,
  prepareSealedSecretUpdate,
  requireTestableRecord,
  resolveDeliverableTarget
} from './outbound-webhook-mutations'
import {
  isWebhookEffectivelyEnabled,
  OutboundWebhookStore,
  toOutboundWebhookView,
  type CommittedWebhookRecord
} from './outbound-webhook-store'
import {
  readHostWebhookDestinationPolicy,
  type WebhookDestinationPolicy
} from './outbound-webhook-url-guard'

export type { WebhookAuthSnapshotCheck, WebhookDeviceAuthProvider, WebhookDeviceAuthReader }

const MAX_STARTUP_EVENT_BUFFER = 100
const SECRET_RECOVERY_COOLDOWN_MS = 5_000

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

export class OutboundWebhookService {
  private readonly store: OutboundWebhookStore
  private readonly auth = new OutboundWebhookAuthGate()
  private readonly registrations = new OutboundWebhookRegistrationGate()
  private readonly diagnostics: OutboundWebhookDiagnosticsTracker
  private readonly delivery: OutboundWebhookDeliveryEngine
  private readonly policy: () => WebhookDestinationPolicy
  private readonly now: () => number
  private readonly shutdownAbort = new AbortController()
  private readonly pendingEvents: OutboundAgentEvent[] = []
  private mutationQueue: Promise<void> = Promise.resolve()
  private loadPromise: Promise<void> | null = null
  private secretRecoveryPromise: Promise<void> | null = null
  private lastSecretRecoveryAt = Number.NEGATIVE_INFINITY
  private disposed = false

  private readonly onAuthRevoked = (generation: number): void => {
    void this.reconcileDeviceAccess(generation).catch((error) =>
      console.warn('[outbound-webhooks] Background device reconciliation failed:', error)
    )
  }

  constructor(private readonly options: OutboundWebhookServiceOptions) {
    this.policy = options.policy ?? readHostWebhookDestinationPolicy
    this.now = options.now ?? Date.now
    this.store = new OutboundWebhookStore({
      profileDirectory: options.profileDirectory,
      allowPlaintext: options.allowPlaintext,
      secretStore: options.secretStore
    })
    this.diagnostics = new OutboundWebhookDiagnosticsTracker(
      this.now,
      () => this.isStoreHealthy() && this.store.isConfigured(),
      () => this.flushDiagnosticsSnapshot()
    )
    this.delivery = new OutboundWebhookDeliveryEngine(
      this.policy,
      {
        resolveTarget: (id, expectedGeneration, opts) =>
          resolveDeliverableTarget({
            snapshot: this.store.getCommittedSnapshot(),
            id,
            expectedGeneration,
            isDisposed: this.disposed,
            hasLoadFailure: this.store.getLoadFailureCode() !== null,
            isAclDegraded: this.store.isAclDegraded(),
            isFenced: (candidateId) => this.auth.isFenced(candidateId),
            allowManuallyDisabled: opts?.allowManuallyDisabled
          }),
        getAuthRevision: () => this.auth.getRevision(),
        peekDeviceStatus: (deviceId) => this.auth.peekStatus(deviceId),
        readFreshAuth: () => this.auth.readFreshForDelivery(this.onAuthRevoked),
        onAttemptComplete: (id, generation, result) =>
          this.diagnostics.recordAttempt(
            this.store.getCommittedSnapshot().get(id),
            generation,
            result
          ),
        onQueueDropped: (id, generation) =>
          this.diagnostics.recordDropped(this.store.getCommittedSnapshot().get(id), generation)
      },
      options.postFn,
      this.now,
      options.attemptTimeoutMs
    )
  }

  /** Fast pre-check so hosts with zero active or recoverable webhooks skip lookups and serialization. */
  hasPotentialRecipients(): boolean {
    if (!this.isStoreHealthy()) {
      return false
    }
    if (!this.store.isLoaded()) {
      return this.store.isConfigured()
    }
    for (const record of this.store.getCommittedSnapshot().values()) {
      if (isWebhookEffectivelyEnabled(record) && !this.auth.isFenced(record.id)) {
        return true
      }
    }
    return (
      this.store.hasRecoverableEnabledCredentials() &&
      this.now() - this.lastSecretRecoveryAt >= SECRET_RECOVERY_COOLDOWN_MS
    )
  }

  start(): Promise<void> {
    if (this.loadPromise) {
      return this.loadPromise
    }
    const run = this.withMutationLock(async () => {
      const loaded = await this.store.load()
      this.diagnostics.syncLoaded(this.store.getCommittedSnapshot(), loaded)
    })
      .then(() => this.flushPendingEvents())
      .catch((error) => console.warn('[outbound-webhooks] Startup load failed:', error))
      .finally(() => {
        if (
          (this.store.getLoadFailureCode() !== null || !this.store.isLoaded()) &&
          this.loadPromise === run
        ) {
          this.loadPromise = null
        }
      })
    this.loadPromise = run
    return run
  }

  async reload(): Promise<void> {
    await this.withMutationLock(async () => {
      const loaded = await this.store.load()
      if (this.store.getLoadFailureCode() !== null) {
        this.loadPromise = null
        this.delivery.cancelAll()
        return
      }
      this.diagnostics.syncLoaded(this.store.getCommittedSnapshot(), loaded, true)
    })
  }

  setDeviceAuthorizer(provider: WebhookDeviceAuthProvider | WebhookDeviceAuthReader): void {
    this.auth.setProvider(provider)
  }

  /** Synchronously invalidates pending commits and cancels affected deliveries/tests the instant pairing state changes. */
  notePairingStateChanged(nextRevision: number): void {
    this.auth.applyPairingStateChange(
      nextRevision,
      this.store.getCommittedSnapshot(),
      this.delivery
    )
  }

  dispatchEvent(event: OutboundAgentEvent): void {
    if (!this.isStoreHealthy()) {
      return
    }
    if (!this.store.isLoaded()) {
      if (this.store.isConfigured()) {
        this.bufferPendingEvent(event)
        void this.start()
      }
      return
    }
    if (
      this.store.hasRecoverableEnabledCredentials() &&
      (this.secretRecoveryPromise ||
        this.now() - this.lastSecretRecoveryAt >= SECRET_RECOVERY_COOLDOWN_MS)
    ) {
      this.bufferPendingEvent(event)
      void this.triggerSecretRecovery()
      return
    }
    this.dispatchLoadedEvent(event)
  }

  async register(
    input: OutboundWebhookRegisterInput,
    createdByDeviceId: string | null
  ): Promise<{ webhook: OutboundWebhookView; generatedSecret?: string }> {
    this.assertNotDisposed()
    await this.ensureLoadedForAccess()
    if (createdByDeviceId) {
      await this.auth.assertAuthorized(createdByDeviceId, this.onAuthRevoked)
    }
    return this.registrations.run({
      input,
      createdByDeviceId,
      snapshot: this.store.getCommittedSnapshot(),
      toView: (record) => this.toView(record),
      policy: this.policy,
      store: this.store,
      shutdownSignal: this.shutdownAbort.signal,
      assertNotDisposed: () => this.assertNotDisposed(),
      commitPrepared: ({ callerKey, fingerprint, secret, generatedSecret, sealed }) =>
        this.runLockedMutation(createdByDeviceId, async (authRevision) => {
          if (input.operationId) {
            const existing = findCommittedIdempotentRecord(
              this.store.getCommittedSnapshot(),
              callerKey,
              input.operationId,
              fingerprint
            )
            if (existing) {
              return { webhook: this.toView(existing) }
            }
          }
          const { record, nextSnapshot } = planRegisteredWebhook({
            snapshot: this.store.getCommittedSnapshot(),
            input,
            createdByDeviceId,
            fingerprint,
            secret,
            sealed,
            timestamp: this.now()
          })
          await this.commit(nextSnapshot, {
            callerDeviceId: createdByDeviceId,
            expectedAuthRevision: authRevision,
            onPublished: () => this.diagnostics.seed(record.id, record.generation)
          })
          return { webhook: this.toView(record), ...(generatedSecret ? { generatedSecret } : {}) }
        })
    })
  }

  async list(includeDisabled = true): Promise<OutboundWebhookView[]> {
    await this.ensureLoadedForAccess()
    this.store.assertReadable()
    return this.auth.buildEffectiveViews({
      records: [...this.store.getCommittedSnapshot().values()],
      aclDegraded: this.store.isAclDegraded(),
      includeDisabled,
      toView: (record) => this.toView(record),
      onRevoked: this.onAuthRevoked
    })
  }

  async update(
    input: OutboundWebhookUpdateInput,
    callerDeviceId: string | null
  ): Promise<{ webhook: OutboundWebhookView; generatedSecret?: string }> {
    this.assertNotDisposed()
    await this.ensureLoadedForAccess()
    if (callerDeviceId) {
      await this.auth.assertAuthorized(callerDeviceId, this.onAuthRevoked)
    }
    const secretUpdate =
      input.secret || input.rotateSecret
        ? await prepareSealedSecretUpdate(this.store, input.secret, input.rotateSecret === true)
        : undefined
    return await this.runLockedMutation(callerDeviceId, async (authRevision) => {
      const { updated, deliveryChanged, nextSnapshot } = planUpdatedWebhook({
        snapshot: this.store.getCommittedSnapshot(),
        input,
        isRevokedFence: (id) => this.auth.isFenced(id),
        nextSecret: secretUpdate?.secret,
        nextSealedSecret: secretUpdate?.sealed,
        timestamp: this.now()
      })
      await this.commit(nextSnapshot, {
        callerDeviceId,
        expectedAuthRevision: authRevision,
        onPublished: () => {
          if (deliveryChanged) {
            this.delivery.cancelSubscription(updated.id)
          }
        }
      })
      return {
        webhook: this.toView(updated),
        ...(secretUpdate?.generated ? { generatedSecret: secretUpdate.generated } : {})
      }
    })
  }

  async delete(id: string, callerDeviceId: string | null = null): Promise<boolean> {
    this.assertNotDisposed()
    await this.ensureLoadedForAccess()
    return await this.runLockedMutation(callerDeviceId, async (authRevision) => {
      const snapshot = this.store.getCommittedSnapshot()
      if (!snapshot.has(id)) {
        return false
      }
      const nextSnapshot = new Map(snapshot)
      nextSnapshot.delete(id)
      await this.commit(nextSnapshot, {
        callerDeviceId,
        expectedAuthRevision: authRevision,
        onPublished: () => {
          this.delivery.cancelSubscription(id)
          this.diagnostics.delete(id)
          this.auth.clearFence(id)
        }
      })
      return true
    })
  }

  async test(id: string, callerDeviceId: string | null = null): Promise<OutboundWebhookTestResult> {
    this.assertNotDisposed()
    await this.ensureLoadedForAccess()
    this.store.assertReadable()
    const record = requireTestableRecord(
      this.store.getCommittedSnapshot(),
      id,
      this.store.isAclDegraded(),
      (candidateId) => this.auth.isFenced(candidateId)
    )
    const synthetic = buildSyntheticTestEvent(record, this.options.hostId(), this.now())
    const result = await this.delivery.deliverTest({
      subscriptionId: record.id,
      expectedGeneration: record.generation,
      eventId: synthetic.eventId,
      rawBody: JSON.stringify(synthetic),
      callerDeviceId
    })
    return {
      delivered: result.ok,
      status: result.status,
      error: result.error,
      eventId: synthetic.eventId
    }
  }

  /** Persistently marks subscriptions revoked ONLY when pairing authoritatively proves device revocation. */
  async reconcileDeviceAccess(expectedAuthGeneration?: number): Promise<void> {
    if (this.disposed) {
      return
    }
    this.auth.recordReconcileTarget(expectedAuthGeneration)
    await this.withMutationLock(async () => {
      if (this.disposed) {
        return
      }
      await this.ensureLoadedInsideLock()
      if (this.store.getLoadFailureCode() !== null) {
        return
      }
      await this.auth.reconcile({
        snapshot: this.store.getCommittedSnapshot(),
        delivery: this.delivery,
        timestamp: this.now(),
        commit: (nextSnapshot, expectedAuthRevision, onPublished) =>
          this.commit(nextSnapshot, { callerDeviceId: null, expectedAuthRevision, onPublished })
      })
    })
  }

  dispose(): void {
    this.disposed = true
    this.shutdownAbort.abort('disposed')
    this.pendingEvents.length = 0
    this.diagnostics.dispose()
    this.delivery.dispose()
  }

  private async commit(
    nextSnapshot: ReadonlyMap<string, CommittedWebhookRecord>,
    options: {
      callerDeviceId: string | null
      expectedAuthRevision: number
      onPublished?: () => void
    }
  ): Promise<void> {
    const published = await this.store.commitSnapshot(
      nextSnapshot,
      (entry) => this.diagnostics.read(entry),
      {
        shouldPublish: () =>
          !this.disposed &&
          this.auth.canPublish(options.callerDeviceId, options.expectedAuthRevision),
        onPublished: options.onPublished
      }
    )
    if (!published) {
      this.assertNotDisposed()
      throw this.auth.describePublishRejection(options.callerDeviceId)
    }
  }

  private runLockedMutation<T>(
    callerDeviceId: string | null,
    work: (authRevision: number) => Promise<T>
  ): Promise<T> {
    return this.withMutationLock(async () => {
      this.assertNotDisposed()
      await this.ensureLoadedInsideLock()
      this.store.assertWritable()
      const authRevision = callerDeviceId
        ? await this.auth.assertAuthorized(callerDeviceId, this.onAuthRevoked)
        : this.auth.getRevision()
      return await work(authRevision)
    })
  }

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new Error('service_disposed: Outbound webhook service is shut down')
    }
  }

  private async ensureLoadedForAccess(): Promise<void> {
    if (!this.store.isLoaded() || this.store.getLoadFailureCode() !== null) {
      await this.start()
    } else if (this.store.hasUnreadableCredentials()) {
      await this.withMutationLock(() => this.store.retryUnsealUnreadable())
    }
  }

  private async ensureLoadedInsideLock(): Promise<void> {
    if (!this.store.isLoaded() || this.store.getLoadFailureCode() !== null) {
      const loaded = await this.store.load()
      this.diagnostics.syncLoaded(this.store.getCommittedSnapshot(), loaded)
    } else if (this.store.hasUnreadableCredentials()) {
      await this.store.retryUnsealUnreadable()
    }
  }

  private triggerSecretRecovery(): Promise<void> {
    if (this.secretRecoveryPromise) {
      return this.secretRecoveryPromise
    }
    this.lastSecretRecoveryAt = this.now()
    const run = this.withMutationLock(() => this.store.retryUnsealUnreadable())
      .then(() => this.flushPendingEvents())
      .catch((error) => console.warn('[outbound-webhooks] Secret recovery check failed:', error))
      .finally(() => {
        if (this.secretRecoveryPromise === run) {
          this.secretRecoveryPromise = null
        }
      })
    this.secretRecoveryPromise = run
    return run
  }

  private bufferPendingEvent(event: OutboundAgentEvent): void {
    if (this.pendingEvents.length < MAX_STARTUP_EVENT_BUFFER) {
      this.pendingEvents.push(event)
    }
  }

  private flushPendingEvents(): void {
    if (this.disposed || this.pendingEvents.length === 0) {
      return
    }
    for (const event of this.pendingEvents.splice(0)) {
      this.dispatchLoadedEvent(event)
    }
  }

  private dispatchLoadedEvent(event: OutboundAgentEvent): void {
    if (!this.isStoreHealthy()) {
      return
    }
    const matched = collectMatchingSubscriptions(this.store.getCommittedSnapshot(), event, (id) =>
      this.auth.isFenced(id)
    )
    if (matched.length === 0) {
      return
    }
    const rawBody = JSON.stringify(event)
    for (const record of matched) {
      this.delivery.enqueue(record.id, record.generation, event.eventId, rawBody)
    }
  }

  private isStoreHealthy(): boolean {
    return !this.disposed && !this.store.isAclDegraded() && this.store.getLoadFailureCode() === null
  }

  private toView(record: CommittedWebhookRecord): OutboundWebhookView {
    const effective = this.auth.isFenced(record.id) ? { ...record, revoked: true } : record
    return toOutboundWebhookView(effective, this.diagnostics.read(record))
  }

  private flushDiagnosticsSnapshot(): Promise<void> {
    return this.withMutationLock(async () => {
      if (this.isStoreHealthy()) {
        await this.store.commitSnapshot(this.store.getCommittedSnapshot(), (entry) =>
          this.diagnostics.read(entry)
        )
      }
    })
  }

  private withMutationLock<T>(run: () => Promise<T>): Promise<T> {
    const next = this.mutationQueue.then(run, run)
    this.mutationQueue = next.then(
      () => {},
      () => {}
    )
    return next
  }
}
