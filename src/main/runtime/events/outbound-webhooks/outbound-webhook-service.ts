import { randomUUID } from 'node:crypto'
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
  OutboundWebhookAuthGate,
  type WebhookAuthSnapshotCheck,
  type WebhookDeviceAuthProvider,
  type WebhookDeviceAuthReader
} from './outbound-webhook-auth'
import {
  OutboundWebhookDeliveryEngine,
  type DeliveryDeviceAuthOutcome,
  type WebhookPostFn
} from './outbound-webhook-delivery'
import { OutboundWebhookDiagnosticsTracker } from './outbound-webhook-diagnostics'
import { OutboundWebhookEventRouter } from './outbound-webhook-event-router'
import {
  findCommittedIdempotentRecord,
  planRegisteredWebhook,
  planUpdatedWebhook,
  resolveDeliverableTarget
} from './outbound-webhook-mutations'
import {
  OutboundWebhookRegistrationGate,
  prepareSealedSecretUpdate
} from './outbound-webhook-registration'
import { SubscriptionUnsealWaiters } from './outbound-webhook-sealing'
import { OutboundWebhookStore, type CommittedWebhookRecord } from './outbound-webhook-store'
import { runSyntheticWebhookTest } from './outbound-webhook-test'
import {
  readHostWebhookDestinationPolicy,
  type WebhookDestinationPolicy
} from './outbound-webhook-url-guard'

export type { WebhookAuthSnapshotCheck, WebhookDeviceAuthProvider, WebhookDeviceAuthReader }

const DEFAULT_ATTEMPT_TIMEOUT_MS = 10_000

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
  private readonly router: OutboundWebhookEventRouter
  private readonly policy: () => WebhookDestinationPolicy
  private readonly now: () => number
  private readonly attemptTimeoutMs: number
  private readonly shutdownAbort = new AbortController()
  private readonly activeUnsealWaiters = new SubscriptionUnsealWaiters()
  private mutationQueue: Promise<void> = Promise.resolve()
  private loadStructurePromise: Promise<void> | null = null
  private disposed = false

  private readonly onAuthRevoked = (generation: number): void => {
    void this.reconcileDeviceAccess(generation).catch((error) =>
      console.warn('[outbound-webhooks] Background device reconciliation failed:', error)
    )
  }

  private readonly onStoppedSubscription = (id: string): void => {
    this.router.clearPendingForSubscription(id)
    this.activeUnsealWaiters.wake(id)
  }

  constructor(private readonly options: OutboundWebhookServiceOptions) {
    this.policy = options.policy ?? readHostWebhookDestinationPolicy
    this.now = options.now ?? Date.now
    this.attemptTimeoutMs = options.attemptTimeoutMs ?? DEFAULT_ATTEMPT_TIMEOUT_MS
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
      this.attemptTimeoutMs
    )
    this.router = new OutboundWebhookEventRouter({
      store: this.store,
      delivery: this.delivery,
      now: this.now,
      isDisposed: () => this.disposed,
      isFenced: (id) => this.auth.isFenced(id),
      hasActiveLoad: () => this.loadStructurePromise !== null,
      triggerLoad: () => this.ensureStructureLoaded(),
      unsealSubscription: (id) => this.unsealRecordIfNeeded(id)
    })
  }

  /** Fast pre-check so hosts with zero active or recoverable webhooks skip lookups and serialization. */
  hasPotentialRecipients(): boolean {
    return this.router.hasPotentialRecipients()
  }

  setDeviceAuthorizer(provider: WebhookDeviceAuthProvider): void {
    this.auth.setProvider(provider)
  }

  dispatchEvent(event: OutboundAgentEvent): void {
    this.router.dispatchEvent(event)
  }

  /** Loads store structure under lock (~1ms), then unseals enabled non-revoked records lock-free. */
  async start(): Promise<void> {
    await this.ensureStructureLoaded()
    if (this.disposed || this.store.getLoadFailureCode() !== null) {
      return
    }
    const enabledIds = [...this.store.getCommittedSnapshot().values()]
      .filter((record) => this.isActiveCandidate(record))
      .map((record) => record.id)
    await Promise.all(enabledIds.map((id) => this.unsealRecordIfNeeded(id)))
  }

  /** Synchronously invalidates pending commits and cancels affected deliveries/tests the instant pairing state changes. */
  notePairingStateChanged(nextRevision: number): void {
    this.auth.applyPairingStateChange(
      nextRevision,
      this.store.getCommittedSnapshot(),
      this.delivery,
      this.onStoppedSubscription
    )
  }

  async register(
    input: OutboundWebhookRegisterInput,
    createdByDeviceId: string | null
  ): Promise<{ webhook: OutboundWebhookView; generatedSecret?: string }> {
    this.assertNotDisposed()
    await this.ensureStructureLoaded()
    if (createdByDeviceId) {
      await this.auth.assertAuthorized(createdByDeviceId, this.onAuthRevoked)
    }
    return this.registrations.run({
      input,
      createdByDeviceId,
      getSnapshot: () => this.store.getCommittedSnapshot(),
      refreshTarget: (id) => this.unsealRecordIfNeeded(id),
      toView: (record) => this.toEffectiveView(record),
      policy: this.policy,
      store: this.store,
      shutdownSignal: this.shutdownAbort.signal,
      assertNotDisposed: () => this.assertNotDisposed(),
      commitPrepared: ({
        callerKey,
        fingerprint,
        acceptedFingerprints,
        secret,
        generatedSecret,
        sealed
      }) =>
        this.runLockedMutation(createdByDeviceId, async (authRevision) => {
          if (input.operationId) {
            const existing = findCommittedIdempotentRecord(
              this.store.getCommittedSnapshot(),
              callerKey,
              input.operationId,
              acceptedFingerprints
            )
            if (existing) {
              return { webhook: this.toEffectiveView(existing) }
            }
          }
          const { record, nextSnapshot } = planRegisteredWebhook({
            snapshot: this.store.getCommittedSnapshot(),
            id: `owh_${randomUUID().replace(/-/g, '')}`,
            input,
            createdByDeviceId,
            fingerprint,
            secret,
            sealed,
            generation: this.store.peekNextGeneration(),
            timestamp: this.now()
          })
          await this.commit(nextSnapshot, {
            callerDeviceId: createdByDeviceId,
            expectedAuthRevision: authRevision,
            onPublished: () => this.diagnostics.seed(record.id, record.generation)
          })
          return {
            webhook: this.toEffectiveView(record, 'authorized'),
            ...(generatedSecret ? { generatedSecret } : {})
          }
        })
    })
  }

  async list(includeDisabled = true): Promise<OutboundWebhookView[]> {
    await this.ensureStructureLoaded()
    this.store.assertReadable()
    const snapshot = this.store.getCommittedSnapshot()
    if (includeDisabled) {
      await Promise.all([...snapshot.keys()].map((id) => this.unsealRecordIfNeeded(id)))
    } else {
      const activeIds = [...snapshot.values()]
        .filter((record) => this.isActiveCandidate(record))
        .map((record) => record.id)
      await Promise.all(
        activeIds.map((id) => this.activeUnsealWaiters.wait(id, this.unsealRecordIfNeeded(id)))
      )
    }
    const selectLiveRecords = (): CommittedWebhookRecord[] =>
      !includeDisabled && this.disposed
        ? []
        : [...this.store.getCommittedSnapshot().values()].filter(
            (r) =>
              includeDisabled || (this.isActiveCandidate(r) && r.url !== null && r.secret !== null)
          )
    return this.auth.buildEffectiveViews({
      getRecords: selectLiveRecords,
      readDiagnostics: (record) => this.diagnostics.read(record),
      aclDegraded: this.store.isAclDegraded(),
      includeDisabled,
      onRevoked: this.onAuthRevoked,
      waitForAuth: includeDisabled
        ? undefined
        : (pairedIds, auth) => this.activeUnsealWaiters.waitWhileAnyActive(pairedIds, auth)
    })
  }

  private isActiveCandidate(record: CommittedWebhookRecord): boolean {
    return record.enabled && !record.revoked && !this.auth.isFenced(record.id)
  }

  async update(
    input: OutboundWebhookUpdateInput,
    callerDeviceId: string | null
  ): Promise<{ webhook: OutboundWebhookView; generatedSecret?: string }> {
    this.assertNotDisposed()
    await this.ensureStructureLoaded()
    // Disabling a subscription without touching its secret never needs to wait on credential unsealing.
    if (input.enabled !== false || input.secret !== undefined || input.rotateSecret === true) {
      await this.unsealRecordIfNeeded(input.id)
    }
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
        nextGeneration: this.store.peekNextGeneration(),
        timestamp: this.now()
      })
      await this.commit(nextSnapshot, {
        callerDeviceId,
        expectedAuthRevision: authRevision,
        onPublished: () => {
          if (deliveryChanged) {
            this.router.clearPendingForSubscription(updated.id)
            this.delivery.cancelSubscription(updated.id)
          }
          if (!updated.enabled || updated.revoked) {
            this.activeUnsealWaiters.wake(updated.id)
          }
        }
      })
      const authStatus: DeliveryDeviceAuthOutcome =
        updated.createdByDeviceId === null
          ? 'authorized'
          : callerDeviceId === updated.createdByDeviceId
            ? 'authorized'
            : (await this.auth.readFreshSnapshot()).statusFor(updated.createdByDeviceId)
      const committed = this.store.getCommittedSnapshot().get(updated.id) ?? updated
      return {
        webhook: this.toEffectiveView(committed, authStatus),
        ...(secretUpdate?.generated ? { generatedSecret: secretUpdate.generated } : {})
      }
    })
  }

  async delete(id: string, callerDeviceId: string | null = null): Promise<boolean> {
    this.assertNotDisposed()
    await this.ensureStructureLoaded()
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
          this.router.clearPendingForSubscription(id)
          this.delivery.cancelSubscription(id)
          this.diagnostics.delete(id)
          this.auth.clearFence(id)
          this.activeUnsealWaiters.wake(id)
        }
      })
      return true
    })
  }

  test(id: string, callerDeviceId: string | null = null): Promise<OutboundWebhookTestResult> {
    return runSyntheticWebhookTest({
      id,
      callerDeviceId,
      hostId: this.options.hostId(),
      attemptTimeoutMs: this.attemptTimeoutMs,
      now: this.now,
      store: this.store,
      delivery: this.delivery,
      isFenced: (candidateId) => this.auth.isFenced(candidateId),
      assertNotDisposed: () => this.assertNotDisposed(),
      ensureStructureLoaded: () => this.ensureStructureLoaded(),
      unsealRecordIfNeeded: (candidateId) => this.unsealRecordIfNeeded(candidateId)
    })
  }

  /** Coalesces concurrent device-access reconciliation passes so at most one active loop runs per service. */
  reconcileDeviceAccess(expectedAuthGeneration?: number): Promise<void> {
    return this.auth.reconcileCoalesced({
      expectedAuthGeneration,
      isDisposed: () => this.disposed,
      runPass: () =>
        this.withMutationLock(async () => {
          if (this.disposed) {
            return null
          }
          await this.loadStructureOnceInsideLock()
          if (this.store.getLoadFailureCode() !== null) {
            return null
          }
          return await this.auth.reconcile({
            snapshot: this.store.getCommittedSnapshot(),
            delivery: this.delivery,
            onStoppedSubscription: this.onStoppedSubscription,
            startingGeneration: this.store.peekNextGeneration(),
            timestamp: this.now(),
            commit: (nextSnapshot, expectedAuthRevision, onPublished) =>
              this.commit(nextSnapshot, { callerDeviceId: null, expectedAuthRevision, onPublished })
          })
        })
    })
  }

  dispose(): void {
    this.disposed = true
    this.shutdownAbort.abort('disposed')
    this.activeUnsealWaiters.wakeAll()
    this.router.dispose()
    this.diagnostics.dispose()
    this.delivery.dispose()
  }

  private ensureStructureLoaded(): Promise<void> {
    if (this.store.isLoaded() && this.store.getLoadFailureCode() === null) {
      return Promise.resolve()
    }
    if (this.loadStructurePromise) {
      return this.loadStructurePromise
    }
    const run = this.withMutationLock(() => this.loadStructureOnceInsideLock())
      .catch((error) => {
        this.router.clearStartupPendingEvents()
        console.warn('[outbound-webhooks] Startup load failed:', error)
      })
      .finally(() => {
        if (this.loadStructurePromise === run) {
          this.loadStructurePromise = null
        }
      })
    this.loadStructurePromise = run
    return run
  }

  /** Single shared structure-load path inside the lock so reconcile and normal startup never double-load or drop buffered events. */
  private async loadStructureOnceInsideLock(): Promise<void> {
    if (this.store.isLoaded() && this.store.getLoadFailureCode() === null) {
      return
    }
    const loaded = await this.store.loadStructure()
    if (this.store.getLoadFailureCode() !== null) {
      this.router.clearStartupPendingEvents()
      return
    }
    this.diagnostics.syncLoaded(this.store.getCommittedSnapshot(), loaded)
    this.router.flushStartupPendingEvents()
  }

  private unsealRecordIfNeeded(id: string): Promise<void> {
    return this.store.unsealRecordIfNeeded(id, () => {
      if (!this.disposed) {
        this.router.drainIfDeliverable(id)
      }
    })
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
      await this.loadStructureOnceInsideLock()
      this.store.assertWritable()
      const authRevision = callerDeviceId
        ? await this.auth.assertAuthorized(callerDeviceId, this.onAuthRevoked)
        : this.auth.getRevision()
      return await work(authRevision)
    })
  }

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new OutboundWebhookError('service_disposed', 'Outbound webhook service is shut down')
    }
  }

  private isStoreHealthy(): boolean {
    return !this.disposed && !this.store.isAclDegraded() && this.store.getLoadFailureCode() === null
  }

  private toEffectiveView(
    record: CommittedWebhookRecord,
    authStatus?: DeliveryDeviceAuthOutcome
  ): OutboundWebhookView {
    return this.auth.toEffectiveView({
      record,
      diagnostics: this.diagnostics.read(record),
      aclDegraded: this.store.isAclDegraded(),
      authStatus
    })
  }

  private flushDiagnosticsSnapshot(): Promise<void> {
    return this.withMutationLock(async () => {
      if (this.isStoreHealthy()) {
        await this.store.commitSnapshot(
          this.store.getCommittedSnapshot(),
          (entry) => this.diagnostics.read(entry),
          { keepCurrentSnapshot: true, shouldPublish: () => this.isStoreHealthy() }
        )
      }
    })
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
