import {
  OutboundWebhookError,
  type OutboundWebhookDiagnostics,
  type OutboundWebhookView
} from '#shared/outbound-webhooks/outbound-webhook-types'
import type {
  DeliveryAuthCheckResult,
  DeliveryDeviceAuthOutcome,
  OutboundWebhookDeliveryEngine
} from './outbound-webhook-delivery'
import { planRevocationReconciliation, toOutboundWebhookView } from './outbound-webhook-mutations'
import type { SubscriptionUnsealWaiters } from './outbound-webhook-sealing'
import type { CommittedWebhookRecord } from './outbound-webhook-store'

export type WebhookAuthSnapshotCheck = {
  generation: number
  statusFor: (deviceId: string) => DeliveryDeviceAuthOutcome
}

export type WebhookDeviceAuthReader = () => Promise<WebhookAuthSnapshotCheck>

export type WebhookDeviceAuthProvider = {
  getRevision: () => number
  peekStatus: (deviceId: string) => DeliveryDeviceAuthOutcome
  readFreshSnapshot: WebhookDeviceAuthReader
}

/** Owns paired-device authorization checks, revision fencing, effective view status and revocation reconciliation. */
export class OutboundWebhookAuthGate {
  private readonly revokedFenceIds = new Set<string>()
  private revision = 0
  private latestReconcileGeneration = 0
  private lastCompletedReconcileGeneration = -1
  private reconcilePromise: Promise<void> | null = null
  private reconcileRerunRequested = false
  private provider: WebhookDeviceAuthProvider = {
    getRevision: () => this.revision,
    peekStatus: () => 'indeterminate',
    readFreshSnapshot: async () => ({
      generation: this.revision,
      statusFor: () => 'indeterminate'
    })
  }

  setProvider(provider: WebhookDeviceAuthProvider): void {
    this.provider = provider
    this.revision = Math.max(this.revision, provider.getRevision())
  }

  getRevision(): number {
    return Math.max(this.revision, this.provider.getRevision())
  }

  peekStatus(deviceId: string): DeliveryDeviceAuthOutcome {
    return this.provider.peekStatus(deviceId)
  }

  isFenced(id: string): boolean {
    return this.revokedFenceIds.has(id)
  }

  clearFence(id: string): void {
    this.revokedFenceIds.delete(id)
  }

  /** Coalesces concurrent device-access reconciliation passes so at most one loop runs at a time. */
  reconcileCoalesced(args: {
    expectedAuthGeneration?: number
    isDisposed: () => boolean
    runPass: () => Promise<number | null>
  }): Promise<void> {
    if (args.isDisposed()) {
      return Promise.resolve()
    }
    this.recordReconcileTarget(args.expectedAuthGeneration)
    if (this.reconcilePromise) {
      this.reconcileRerunRequested = true
      return this.reconcilePromise
    }
    const run = (async () => {
      do {
        this.reconcileRerunRequested = false
        const gen = await args.runPass()
        if (gen !== null) {
          this.lastCompletedReconcileGeneration = Math.max(
            this.lastCompletedReconcileGeneration,
            gen
          )
        }
      } while (
        !args.isDisposed() &&
        this.reconcileRerunRequested &&
        this.hasPendingReconcileWork(this.lastCompletedReconcileGeneration)
      )
    })().finally(() => {
      if (this.reconcilePromise === run) {
        this.reconcilePromise = null
      }
    })
    this.reconcilePromise = run
    return run
  }

  private recordReconcileTarget(generation?: number): void {
    if (generation !== undefined) {
      this.latestReconcileGeneration = Math.max(this.latestReconcileGeneration, generation)
    }
  }

  private hasPendingReconcileWork(completedGeneration: number): boolean {
    return Math.max(this.latestReconcileGeneration, this.getRevision()) > completedGeneration
  }

  /** Synchronously fences revoked subscriptions and cancels affected deliveries/tests on pairing changes. */
  applyPairingStateChange(
    nextRevision: number,
    snapshot: ReadonlyMap<string, CommittedWebhookRecord>,
    delivery: Pick<OutboundWebhookDeliveryEngine, 'cancelSubscription' | 'cancelTestsMatching'>,
    onStoppedSubscription: (id: string) => void
  ): void {
    this.revision = Math.max(this.revision, nextRevision)
    for (const record of snapshot.values()) {
      if (!record.createdByDeviceId) {
        continue
      }
      const status = this.provider.peekStatus(record.createdByDeviceId)
      if (status === 'revoked') {
        this.revokedFenceIds.add(record.id)
        onStoppedSubscription(record.id)
        delivery.cancelSubscription(record.id, 'device_revoked')
      } else if (status === 'indeterminate') {
        onStoppedSubscription(record.id)
        delivery.cancelSubscription(record.id, 'auth_unavailable')
      }
    }
    delivery.cancelTestsMatching((callerDeviceId) => {
      const status = this.provider.peekStatus(callerDeviceId)
      if (status === 'revoked') {
        return 'device_revoked'
      }
      return status === 'indeterminate' ? 'auth_unavailable' : null
    })
  }

  /** Reconciles stored subscriptions against a fresh pairing snapshot, persisting confirmed revocations only. */
  async reconcile(args: {
    snapshot: ReadonlyMap<string, CommittedWebhookRecord>
    delivery: Pick<OutboundWebhookDeliveryEngine, 'cancelSubscription'>
    onStoppedSubscription: (id: string) => void
    startingGeneration: number
    timestamp: number
    commit: (
      nextSnapshot: ReadonlyMap<string, CommittedWebhookRecord>,
      expectedAuthRevision: number,
      onPublished: () => void
    ) => Promise<void>
  }): Promise<number> {
    const auth = await this.provider.readFreshSnapshot()
    if (auth.generation < this.latestReconcileGeneration) {
      return auth.generation
    }
    const { fencedIds, newlyRevokedIds, nextSnapshot } = planRevocationReconciliation({
      snapshot: args.snapshot,
      statusFor: auth.statusFor,
      startingGeneration: args.startingGeneration,
      timestamp: args.timestamp
    })
    for (const id of fencedIds) {
      this.revokedFenceIds.add(id)
      args.onStoppedSubscription(id)
      args.delivery.cancelSubscription(id, 'device_revoked')
    }
    if (!nextSnapshot) {
      return auth.generation
    }
    await args
      .commit(nextSnapshot, auth.generation, () =>
        newlyRevokedIds.forEach((id) => {
          args.onStoppedSubscription(id)
          args.delivery.cancelSubscription(id, 'device_revoked')
        })
      )
      .catch((error) => {
        if (error instanceof OutboundWebhookError && error.code === 'service_disposed') {
          return
        }
        console.warn(
          '[outbound-webhooks] Failed to persist device revocation reconciliation (in-memory fence remains active):',
          error
        )
      })
    return auth.generation
  }

  async readFreshSnapshot(): Promise<WebhookAuthSnapshotCheck> {
    return this.provider.readFreshSnapshot()
  }

  async readFreshForDelivery(
    onRevoked: (generation: number) => void
  ): Promise<DeliveryAuthCheckResult> {
    const snapshot = await this.provider.readFreshSnapshot()
    return {
      revision: Math.max(this.revision, snapshot.generation),
      statusFor: (deviceId) => {
        const outcome = snapshot.statusFor(deviceId)
        if (outcome === 'revoked') {
          onRevoked(snapshot.generation)
        }
        return outcome
      }
    }
  }

  async assertAuthorized(
    deviceId: string,
    onRevoked: (generation: number) => void
  ): Promise<number> {
    const snapshot = await this.provider.readFreshSnapshot()
    const outcome = snapshot.statusFor(deviceId)
    if (outcome === 'authorized') {
      return Math.max(this.revision, snapshot.generation)
    }
    if (outcome === 'revoked') {
      onRevoked(snapshot.generation)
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

  canPublish(callerDeviceId: string | null, expectedAuthRevision: number): boolean {
    if (callerDeviceId === null) {
      return true
    }
    return (
      this.getRevision() === expectedAuthRevision &&
      this.provider.peekStatus(callerDeviceId) === 'authorized'
    )
  }

  describePublishRejection(callerDeviceId: string | null): Error {
    if (callerDeviceId !== null) {
      const status = this.provider.peekStatus(callerDeviceId)
      if (status === 'revoked') {
        return new OutboundWebhookError(
          'device_revoked',
          'Paired device is not authorized for outbound webhooks'
        )
      }
      if (status === 'indeterminate') {
        return new OutboundWebhookError(
          'pairing_unavailable',
          'Paired device authorization could not be verified'
        )
      }
    }
    return new OutboundWebhookError(
      'pairing_changed',
      'Paired device authorization changed before commit completed; retry'
    )
  }

  /** Unified effective view builder shared by list, register and update responses. */
  toEffectiveView(args: {
    record: CommittedWebhookRecord
    diagnostics: OutboundWebhookDiagnostics
    aclDegraded: boolean
    authStatus?: DeliveryDeviceAuthOutcome
  }): OutboundWebhookView {
    const effectiveRecord = this.revokedFenceIds.has(args.record.id)
      ? { ...args.record, revoked: true }
      : args.record
    const authStatus =
      args.authStatus ??
      (effectiveRecord.createdByDeviceId
        ? this.provider.peekStatus(effectiveRecord.createdByDeviceId)
        : 'authorized')
    return toOutboundWebhookView(effectiveRecord, args.diagnostics, {
      aclDegraded: args.aclDegraded,
      authStatus
    })
  }

  /** Single cohesive listing pipeline: coordinates load, unseal, stop/dispose wakeups and candidate-pinned pairing checks. */
  async listEffectiveViews(args: {
    includeDisabled: boolean
    isDisposed: () => boolean
    waiters: SubscriptionUnsealWaiters
    ensureStructureLoaded: () => Promise<void>
    assertReadable: () => void
    getSnapshot: () => ReadonlyMap<string, CommittedWebhookRecord>
    unsealRecord: (id: string) => Promise<void>
    readDiagnostics: (record: CommittedWebhookRecord) => OutboundWebhookDiagnostics
    isAclDegraded: () => boolean
    onRevoked: (generation: number) => void
  }): Promise<OutboundWebhookView[]> {
    const isActiveCandidate = (record: CommittedWebhookRecord): boolean =>
      record.enabled && !record.revoked && !this.isFenced(record.id)
    if (!args.includeDisabled && args.isDisposed()) {
      return []
    }
    const loaded = args.includeDisabled
      ? (await args.ensureStructureLoaded(), true)
      : await args.waiters.waitUntilDisposed(args.ensureStructureLoaded())
    if (!args.includeDisabled && (!loaded || args.isDisposed())) {
      return []
    }
    args.assertReadable()
    const snapshot = args.getSnapshot()
    const idsToUnseal = args.includeDisabled
      ? [...snapshot.keys()]
      : [...snapshot.values()].filter(isActiveCandidate).map((record) => record.id)
    await Promise.all(
      idsToUnseal.map((id) =>
        args.includeDisabled ? args.unsealRecord(id) : args.waiters.wait(id, args.unsealRecord(id))
      )
    )
    if (!args.includeDisabled && args.isDisposed()) {
      return []
    }
    return this.buildEffectiveViews({
      getRecords: () =>
        !args.includeDisabled && args.isDisposed()
          ? []
          : [...args.getSnapshot().values()].filter(
              (record) =>
                args.includeDisabled ||
                (isActiveCandidate(record) && record.url !== null && record.secret !== null)
            ),
      readDiagnostics: args.readDiagnostics,
      aclDegraded: args.isAclDegraded(),
      includeDisabled: args.includeDisabled,
      onRevoked: args.onRevoked,
      waitForAuth: args.includeDisabled
        ? undefined
        : (pairedIds, authPromise) => args.waiters.waitWhileAnyActive(pairedIds, authPromise)
    })
  }

  async buildEffectiveViews(args: {
    getRecords: () => readonly CommittedWebhookRecord[]
    readDiagnostics: (record: CommittedWebhookRecord) => OutboundWebhookDiagnostics
    aclDegraded: boolean
    includeDisabled: boolean
    onRevoked: (generation: number) => void
    waitForAuth?: (
      pairedRecordIds: readonly string[],
      authPromise: Promise<WebhookAuthSnapshotCheck>
    ) => Promise<WebhookAuthSnapshotCheck | null>
  }): Promise<OutboundWebhookView[]> {
    const MAX_LIST_PAIRING_ATTEMPTS = 3
    // Snapshot tracked IDs at pairing time so later additions never inherit an older pairing verdict.
    const trackedIds = new Set(args.getRecords().map((record) => record.id))
    let authSnapshot: WebhookAuthSnapshotCheck | null = null
    let checkedGenerations = new Map<string, number>()

    for (let attempt = 0; attempt < MAX_LIST_PAIRING_ATTEMPTS; attempt += 1) {
      const candidates = args.getRecords().filter((record) => trackedIds.has(record.id))
      checkedGenerations = new Map(
        candidates
          .filter((record) => record.createdByDeviceId !== null)
          .map((record) => [record.id, record.generation])
      )
      const pairedIds = [...checkedGenerations.keys()]
      if (pairedIds.length === 0) {
        authSnapshot = null
        break
      }
      const authPromise = this.provider.readFreshSnapshot()
      authSnapshot = args.waitForAuth
        ? await args.waitForAuth(pairedIds, authPromise)
        : await authPromise
      if (authSnapshot === null) {
        break
      }
      // Single unified validation rule for both listing modes: re-read if any tracked paired record changed generation during the await.
      const hasChangedPaired = args
        .getRecords()
        .some(
          (record) =>
            trackedIds.has(record.id) &&
            record.createdByDeviceId !== null &&
            checkedGenerations.get(record.id) !== record.generation
        )
      if (!hasChangedPaired) {
        break
      }
    }

    const finalRecords = args.getRecords().filter((record) => {
      if (!trackedIds.has(record.id)) {
        return false
      }
      // Early wake with no pairing snapshot may only include local records (never unverified paired records).
      return args.includeDisabled || authSnapshot !== null || record.createdByDeviceId === null
    })

    let needsReconcile = false
    const views = finalRecords.map((record) => {
      // If a paired record's generation still changed after exhausting retries, stay conservative rather than reusing stale authorization.
      const authStatus: DeliveryDeviceAuthOutcome =
        record.createdByDeviceId === null
          ? 'authorized'
          : authSnapshot && checkedGenerations.get(record.id) === record.generation
            ? authSnapshot.statusFor(record.createdByDeviceId)
            : 'indeterminate'
      // Trigger at most one background reconcile per batch, and only for records not yet persisted revoked.
      if (authStatus === 'revoked' && !record.revoked) {
        needsReconcile = true
      }
      return this.toEffectiveView({
        record,
        diagnostics: args.readDiagnostics(record),
        aclDegraded: args.aclDegraded,
        authStatus
      })
    })
    if (needsReconcile && authSnapshot) {
      args.onRevoked(authSnapshot.generation)
    }
    return args.includeDisabled ? views : views.filter((view) => view.enabled)
  }
}
