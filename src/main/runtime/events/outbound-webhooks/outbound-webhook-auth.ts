import type { OutboundWebhookView } from '#shared/outbound-webhooks/outbound-webhook-types'
import type {
  DeliveryAuthCheckResult,
  DeliveryDeviceAuthOutcome,
  OutboundWebhookDeliveryEngine
} from './outbound-webhook-delivery'
import { planRevocationReconciliation } from './outbound-webhook-mutations'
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

/** Owns paired-device authorization checks, revision fencing and in-memory revocation fences. */
export class OutboundWebhookAuthGate {
  private readonly revokedFenceIds = new Set<string>()
  private revision = 0
  private latestReconcileGeneration = 0
  private provider: WebhookDeviceAuthProvider = {
    getRevision: () => this.revision,
    peekStatus: () => 'indeterminate',
    readFreshSnapshot: async () => ({
      generation: this.revision,
      statusFor: () => 'indeterminate'
    })
  }

  setProvider(provider: WebhookDeviceAuthProvider | WebhookDeviceAuthReader): void {
    if (typeof provider === 'function') {
      let cached: WebhookAuthSnapshotCheck | null = null
      let latestGeneration = 0
      this.provider = {
        getRevision: () => Math.max(this.revision, latestGeneration),
        peekStatus: (deviceId) => (cached ? cached.statusFor(deviceId) : 'authorized'),
        readFreshSnapshot: async () => {
          const snapshot = await provider()
          cached = snapshot
          latestGeneration = Math.max(latestGeneration, snapshot.generation)
          return snapshot
        }
      }
      return
    }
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

  fence(id: string): void {
    this.revokedFenceIds.add(id)
  }

  clearFence(id: string): void {
    this.revokedFenceIds.delete(id)
  }

  recordReconcileTarget(generation?: number): void {
    if (generation !== undefined) {
      this.latestReconcileGeneration = Math.max(this.latestReconcileGeneration, generation)
    }
  }

  /** Reconciles stored subscriptions against a fresh pairing snapshot, persisting confirmed revocations only. */
  async reconcile(args: {
    snapshot: ReadonlyMap<string, CommittedWebhookRecord>
    delivery: Pick<OutboundWebhookDeliveryEngine, 'cancelSubscription'>
    timestamp: number
    commit: (
      nextSnapshot: ReadonlyMap<string, CommittedWebhookRecord>,
      expectedAuthRevision: number,
      onPublished: () => void
    ) => Promise<void>
  }): Promise<void> {
    const auth = await this.provider.readFreshSnapshot()
    if (auth.generation < this.latestReconcileGeneration) {
      return
    }
    const { fencedIds, newlyRevokedIds, nextSnapshot } = planRevocationReconciliation({
      snapshot: args.snapshot,
      statusFor: auth.statusFor,
      timestamp: args.timestamp
    })
    for (const id of fencedIds) {
      this.revokedFenceIds.add(id)
      args.delivery.cancelSubscription(id)
    }
    if (!nextSnapshot) {
      return
    }
    await args
      .commit(nextSnapshot, auth.generation, () =>
        newlyRevokedIds.forEach((id) => args.delivery.cancelSubscription(id, 'device_revoked'))
      )
      .catch((error) => {
        if (error instanceof Error && error.message.startsWith('service_disposed:')) {
          return
        }
        console.warn(
          '[outbound-webhooks] Failed to persist device revocation reconciliation (in-memory fence remains active):',
          error
        )
      })
  }

  /** Synchronously fences revoked subscriptions and cancels affected deliveries/tests on pairing changes. */
  applyPairingStateChange(
    nextRevision: number,
    snapshot: ReadonlyMap<string, CommittedWebhookRecord>,
    delivery: Pick<OutboundWebhookDeliveryEngine, 'cancelSubscription' | 'cancelTestsMatching'>
  ): void {
    this.revision = Math.max(this.revision, nextRevision)
    for (const record of snapshot.values()) {
      if (!record.createdByDeviceId) {
        continue
      }
      const status = this.provider.peekStatus(record.createdByDeviceId)
      if (status === 'revoked') {
        this.revokedFenceIds.add(record.id)
        delivery.cancelSubscription(record.id, 'device_revoked')
      } else if (status === 'indeterminate') {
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
      throw new Error('device_revoked: Paired device is not authorized for outbound webhooks')
    }
    throw new Error('pairing_unavailable: Could not verify paired device authorization right now')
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
        return new Error('device_revoked: Paired device is not authorized for outbound webhooks')
      }
      if (status === 'indeterminate') {
        return new Error('pairing_unavailable: Paired device authorization could not be verified')
      }
    }
    return new Error(
      'pairing_changed: Paired device authorization changed before commit completed; retry'
    )
  }

  async buildEffectiveViews(args: {
    records: readonly CommittedWebhookRecord[]
    aclDegraded: boolean
    includeDisabled: boolean
    toView: (record: CommittedWebhookRecord) => OutboundWebhookView
    onRevoked: (generation: number) => void
  }): Promise<OutboundWebhookView[]> {
    const hasPairedRecords = args.records.some((record) => record.createdByDeviceId !== null)
    const authSnapshot = hasPairedRecords ? await this.provider.readFreshSnapshot() : null
    const views = args.records.map((record) => {
      const authStatus =
        record.createdByDeviceId && authSnapshot
          ? authSnapshot.statusFor(record.createdByDeviceId)
          : 'authorized'
      const view = args.toView(record)
      if (authStatus === 'revoked') {
        args.onRevoked(authSnapshot!.generation)
        return { ...view, enabled: false, pausedReason: 'device_revoked' as const }
      }
      if (args.aclDegraded || authStatus !== 'authorized') {
        return { ...view, enabled: false }
      }
      return view
    })
    return args.includeDisabled ? views : views.filter((view) => view.enabled)
  }
}
