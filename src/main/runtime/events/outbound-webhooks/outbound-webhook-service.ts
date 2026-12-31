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
  OutboundWebhookDeliveryEngine,
  type DeliveryDeviceAuthOutcome,
  type WebhookPostFn
} from './outbound-webhook-delivery'
import {
  computeRegisterFingerprint,
  OutboundWebhookDiagnosticsTracker
} from './outbound-webhook-diagnostics'
import {
  buildSyntheticTestEvent,
  collectMatchingSubscriptions,
  findCommittedIdempotentRecord,
  planRegisteredWebhook,
  planRevocationReconciliation,
  planUpdatedWebhook,
  prepareRegisteredCredentials,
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
  resolveAndValidateWebhookTarget,
  type WebhookDestinationPolicy
} from './outbound-webhook-url-guard'

const MAX_STARTUP_EVENT_BUFFER = 100

export type WebhookAuthSnapshotCheck = {
  generation: number
  statusFor: (deviceId: string) => DeliveryDeviceAuthOutcome
}

export type WebhookDeviceAuthReader = () => Promise<WebhookAuthSnapshotCheck>

type InFlightRegistration = {
  fingerprint: string
  promise: Promise<{ webhook: OutboundWebhookView; generatedSecret?: string }>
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

export class OutboundWebhookService {
  private readonly store: OutboundWebhookStore
  private readonly diagnostics: OutboundWebhookDiagnosticsTracker
  private readonly delivery: OutboundWebhookDeliveryEngine
  private readonly policy: () => WebhookDestinationPolicy
  private readonly now: () => number
  /** In-memory revocation fence applied immediately when revocation is confirmed, even if disk persist fails. */
  private readonly revokedFenceIds = new Set<string>()
  private readonly inFlightRegistrations = new Map<string, InFlightRegistration>()
  private readonly startupBuffer: OutboundAgentEvent[] = []
  private mutationQueue: Promise<void> = Promise.resolve()
  private loadPromise: Promise<void> | null = null
  private disposed = false
  private readAuthSnapshot: WebhookDeviceAuthReader = async () => ({
    generation: 0,
    statusFor: () => 'indeterminate'
  })
  private latestReconcileAuthGeneration = 0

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
      () => !this.disposed && this.store.isConfigured() && !this.store.isAclDegraded(),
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
            isAclDegraded: this.store.isAclDegraded(),
            isFenced: (candidateId) => this.revokedFenceIds.has(candidateId),
            allowManuallyDisabled: opts?.allowManuallyDisabled
          }),
        authorizeDevice: async (deviceId) => {
          const snapshot = await this.readAuthSnapshot()
          const outcome = snapshot.statusFor(deviceId)
          if (outcome === 'revoked') {
            this.scheduleBackgroundReconcile(snapshot.generation)
          }
          return outcome
        },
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

  /** Fast pre-check so hosts with zero active webhooks skip orchestration lookups and envelope serialization. */
  hasPotentialRecipients(): boolean {
    if (this.disposed || this.store.isAclDegraded()) {
      return false
    }
    if (!this.store.isLoaded()) {
      return this.store.isConfigured()
    }
    for (const record of this.store.getCommittedSnapshot().values()) {
      if (isWebhookEffectivelyEnabled(record) && !this.revokedFenceIds.has(record.id)) {
        return true
      }
    }
    return false
  }

  start(): Promise<void> {
    if (this.loadPromise) {
      return this.loadPromise
    }
    const run = this.withMutationLock(async () => {
      const loaded = await this.store.load()
      this.diagnostics.syncLoaded(this.store.getCommittedSnapshot(), loaded)
    })
      .then(() => {
        if (!this.disposed) {
          for (const event of this.startupBuffer.splice(0)) {
            this.dispatchLoadedEvent(event)
          }
        }
      })
      .catch((error) => {
        console.warn('[outbound-webhooks] Startup load failed:', error)
      })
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
      this.diagnostics.syncLoaded(this.store.getCommittedSnapshot(), loaded, true)
    })
  }

  setDeviceAuthorizer(reader: WebhookDeviceAuthReader): void {
    this.readAuthSnapshot = reader
  }

  dispatchEvent(event: OutboundAgentEvent): void {
    if (this.disposed || this.store.isAclDegraded()) {
      return
    }
    if (!this.store.isLoaded()) {
      if (!this.store.isConfigured()) {
        return
      }
      if (this.startupBuffer.length < MAX_STARTUP_EVENT_BUFFER) {
        this.startupBuffer.push(event)
      }
      void this.start()
      return
    }
    this.dispatchLoadedEvent(event)
  }

  async register(
    input: OutboundWebhookRegisterInput,
    createdByDeviceId: string | null
  ): Promise<{ webhook: OutboundWebhookView; generatedSecret?: string }> {
    await this.ensureLoadedForAccess()
    const callerKey = createdByDeviceId ?? 'local'
    const fingerprint = computeRegisterFingerprint(callerKey, input)
    const opKey = input.operationId ? `${callerKey}\0${input.operationId}` : null

    if (opKey) {
      const inFlight = this.inFlightRegistrations.get(opKey)
      if (inFlight) {
        if (inFlight.fingerprint !== fingerprint) {
          throw new Error(
            'idempotency_conflict: operationId is already in use with different parameters'
          )
        }
        return { webhook: (await inFlight.promise).webhook }
      }
      const existing = findCommittedIdempotentRecord(
        this.store.getCommittedSnapshot(),
        callerKey,
        input.operationId!,
        fingerprint
      )
      if (existing) {
        return { webhook: this.toView(existing) }
      }
    }

    const work = this.executeRegister(input, createdByDeviceId, callerKey, fingerprint)
    if (!opKey) {
      return work
    }
    this.inFlightRegistrations.set(opKey, { fingerprint, promise: work })
    return work.finally(() => {
      if (this.inFlightRegistrations.get(opKey)?.promise === work) {
        this.inFlightRegistrations.delete(opKey)
      }
    })
  }

  async list(includeDisabled = true): Promise<OutboundWebhookView[]> {
    await this.ensureLoadedForAccess()
    this.store.assertReadable()
    return [...this.store.getCommittedSnapshot().values()]
      .filter(
        (record) =>
          includeDisabled ||
          (isWebhookEffectivelyEnabled(record) && !this.revokedFenceIds.has(record.id))
      )
      .map((record) => this.toView(record))
  }

  async update(
    input: OutboundWebhookUpdateInput,
    callerDeviceId: string | null
  ): Promise<{ webhook: OutboundWebhookView; generatedSecret?: string }> {
    await this.ensureLoadedForAccess()
    if (callerDeviceId) {
      await this.assertDeviceAuthorized(callerDeviceId)
    }
    const secretUpdate =
      input.secret || input.rotateSecret
        ? await prepareSealedSecretUpdate(this.store, input.secret, input.rotateSecret === true)
        : undefined
    return await this.runLockedMutation(callerDeviceId, async () => {
      const { updated, deliveryChanged, nextSnapshot } = planUpdatedWebhook({
        snapshot: this.store.getCommittedSnapshot(),
        input,
        isRevokedFence: (id) => this.revokedFenceIds.has(id),
        nextSecret: secretUpdate?.secret,
        nextSealedSecret: secretUpdate?.sealed,
        timestamp: this.now()
      })
      await this.commit(nextSnapshot, () => {
        if (deliveryChanged) {
          this.delivery.cancelSubscription(updated.id)
        }
      })
      return {
        webhook: this.toView(updated),
        ...(secretUpdate?.generated ? { generatedSecret: secretUpdate.generated } : {})
      }
    })
  }

  async delete(id: string, callerDeviceId: string | null = null): Promise<boolean> {
    await this.ensureLoadedForAccess()
    return await this.runLockedMutation(callerDeviceId, async () => {
      const snapshot = this.store.getCommittedSnapshot()
      if (!snapshot.has(id)) {
        return false
      }
      const nextSnapshot = new Map(snapshot)
      nextSnapshot.delete(id)
      await this.commit(nextSnapshot, () => {
        this.delivery.cancelSubscription(id)
        this.diagnostics.delete(id)
        this.revokedFenceIds.delete(id)
      })
      return true
    })
  }

  async test(id: string, callerDeviceId: string | null = null): Promise<OutboundWebhookTestResult> {
    await this.ensureLoadedForAccess()
    this.store.assertReadable()
    if (callerDeviceId) {
      await this.assertDeviceAuthorized(callerDeviceId)
    }
    const record = requireTestableRecord(
      this.store.getCommittedSnapshot(),
      id,
      this.store.isAclDegraded(),
      (candidateId) => this.revokedFenceIds.has(candidateId)
    )
    if (record.createdByDeviceId) {
      await this.assertDeviceAuthorized(record.createdByDeviceId)
    }
    const synthetic = buildSyntheticTestEvent(record, this.options.hostId(), this.now())
    const result = await this.delivery.deliverTest({
      subscriptionId: record.id,
      expectedGeneration: record.generation,
      eventId: synthetic.eventId,
      rawBody: JSON.stringify(synthetic)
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
    if (expectedAuthGeneration !== undefined) {
      this.latestReconcileAuthGeneration = Math.max(
        this.latestReconcileAuthGeneration,
        expectedAuthGeneration
      )
    }
    await this.withMutationLock(async () => {
      if (this.disposed) {
        return
      }
      await this.ensureLoadedInsideLock()
      if (this.store.getLoadFailureCode() !== null) {
        return
      }
      const auth = await this.readAuthSnapshot()
      if (auth.generation < this.latestReconcileAuthGeneration) {
        return
      }
      const { fencedIds, newlyRevokedIds, nextSnapshot } = planRevocationReconciliation({
        snapshot: this.store.getCommittedSnapshot(),
        statusFor: auth.statusFor,
        timestamp: this.now()
      })
      for (const id of fencedIds) {
        this.revokedFenceIds.add(id)
        this.delivery.cancelSubscription(id)
      }
      if (!nextSnapshot) {
        return
      }
      await this.commit(nextSnapshot, () =>
        newlyRevokedIds.forEach((id) => this.delivery.cancelSubscription(id))
      ).catch((error) =>
        console.warn(
          '[outbound-webhooks] Failed to persist device revocation reconciliation (in-memory fence remains active):',
          error
        )
      )
    })
  }

  dispose(): void {
    this.disposed = true
    this.startupBuffer.length = 0
    this.diagnostics.dispose()
    this.delivery.dispose()
  }

  private commit(
    nextSnapshot: ReadonlyMap<string, CommittedWebhookRecord>,
    onPublished?: () => void
  ): Promise<boolean> {
    return this.store.commitSnapshot(nextSnapshot, (entry) => this.diagnostics.read(entry), {
      onPublished
    })
  }

  private async executeRegister(
    input: OutboundWebhookRegisterInput,
    createdByDeviceId: string | null,
    callerKey: string,
    fingerprint: string
  ): Promise<{ webhook: OutboundWebhookView; generatedSecret?: string }> {
    if (createdByDeviceId) {
      await this.assertDeviceAuthorized(createdByDeviceId)
    }
    await resolveAndValidateWebhookTarget(input.url, this.policy())
    const { secret, generatedSecret, sealed } = await prepareRegisteredCredentials(
      this.store,
      input.url,
      input.secret
    )

    return await this.runLockedMutation(createdByDeviceId, async () => {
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
      await this.commit(nextSnapshot, () => this.diagnostics.seed(record.id, record.generation))
      return { webhook: this.toView(record), ...(generatedSecret ? { generatedSecret } : {}) }
    })
  }

  private runLockedMutation<T>(callerDeviceId: string | null, work: () => Promise<T>): Promise<T> {
    return this.withMutationLock(async () => {
      await this.ensureLoadedInsideLock()
      this.store.assertWritable()
      if (callerDeviceId) {
        await this.assertDeviceAuthorized(callerDeviceId)
      }
      return await work()
    })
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
      this.diagnostics.syncLoaded(this.store.getCommittedSnapshot(), await this.store.load())
    } else if (this.store.hasUnreadableCredentials()) {
      await this.store.retryUnsealUnreadable()
    }
  }

  private dispatchLoadedEvent(event: OutboundAgentEvent): void {
    if (this.disposed || this.store.isAclDegraded() || this.store.getLoadFailureCode() !== null) {
      return
    }
    const matched = collectMatchingSubscriptions(this.store.getCommittedSnapshot(), event, (id) =>
      this.revokedFenceIds.has(id)
    )
    if (matched.length === 0) {
      return
    }
    const rawBody = JSON.stringify(event)
    for (const record of matched) {
      this.delivery.enqueue(record.id, record.generation, event.eventId, rawBody)
    }
  }

  private async assertDeviceAuthorized(deviceId: string): Promise<void> {
    const snapshot = await this.readAuthSnapshot()
    const outcome = snapshot.statusFor(deviceId)
    if (outcome === 'authorized') {
      return
    }
    if (outcome === 'revoked') {
      this.scheduleBackgroundReconcile(snapshot.generation)
      throw new Error('device_revoked: Paired device is not authorized for outbound webhooks')
    }
    throw new Error('pairing_unavailable: Could not verify paired device authorization right now')
  }

  private scheduleBackgroundReconcile(generation: number): void {
    void this.reconcileDeviceAccess(generation).catch((error) =>
      console.warn('[outbound-webhooks] Background device reconciliation failed:', error)
    )
  }

  private toView(record: CommittedWebhookRecord): OutboundWebhookView {
    const effective = this.revokedFenceIds.has(record.id) ? { ...record, revoked: true } : record
    return toOutboundWebhookView(effective, this.diagnostics.read(record))
  }

  private flushDiagnosticsSnapshot(): Promise<void> {
    return this.withMutationLock(async () => {
      if (
        !this.disposed &&
        this.store.getLoadFailureCode() === null &&
        !this.store.isAclDegraded()
      ) {
        await this.commit(this.store.getCommittedSnapshot())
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
