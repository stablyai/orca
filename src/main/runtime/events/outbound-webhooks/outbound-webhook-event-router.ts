import type { OutboundAgentEvent } from '#shared/outbound-webhooks/outbound-webhook-types'
import type { OutboundWebhookDeliveryEngine } from './outbound-webhook-delivery'
import { collectMatchingSubscriptions } from './outbound-webhook-mutations'
import { isWebhookEffectivelyEnabled, type OutboundWebhookStore } from './outbound-webhook-store'

const MAX_STARTUP_EVENT_BUFFER = 100
const MAX_PENDING_RECOVERY_PER_SUBSCRIPTION = 100
const RECOVERY_COOLDOWN_MS = 5_000

type PinnedRecoveryEvent = {
  generation: number
  eventId: string
  rawBody: string
}

/** Routes lifecycle events to healthy subscriptions immediately and pins recoverable subscriptions at observation time. */
export class OutboundWebhookEventRouter {
  private readonly startupPendingEvents: OutboundAgentEvent[] = []
  private readonly pendingRecoveryBySubscription = new Map<string, PinnedRecoveryEvent[]>()
  private secretRecoveryPromise: Promise<void> | null = null
  private lastSecretRecoveryAt = Number.NEGATIVE_INFINITY
  private lastLoadRetryAt = Number.NEGATIVE_INFINITY

  constructor(
    private readonly deps: {
      store: OutboundWebhookStore
      delivery: Pick<OutboundWebhookDeliveryEngine, 'enqueue'>
      now: () => number
      isDisposed: () => boolean
      isFenced: (id: string) => boolean
      hasActiveLoad: () => boolean
      triggerLoad: () => Promise<void>
      withMutationLock: <T>(run: () => Promise<T>) => Promise<T>
    }
  ) {}

  hasPotentialRecipients(): boolean {
    if (this.deps.isDisposed() || this.deps.store.isAclDegraded()) {
      return false
    }
    if (!this.deps.store.isLoaded()) {
      return this.deps.store.isConfigured()
    }
    if (this.deps.store.getLoadFailureCode() !== null) {
      return (
        this.deps.store.isConfigured() &&
        (this.deps.hasActiveLoad() ||
          this.deps.now() - this.lastLoadRetryAt >= RECOVERY_COOLDOWN_MS)
      )
    }
    for (const record of this.deps.store.getCommittedSnapshot().values()) {
      if (isWebhookEffectivelyEnabled(record) && !this.deps.isFenced(record.id)) {
        return true
      }
    }
    return (
      this.deps.store.hasRecoverableEnabledCredentials() &&
      (this.secretRecoveryPromise !== null ||
        this.deps.now() - this.lastSecretRecoveryAt >= RECOVERY_COOLDOWN_MS)
    )
  }

  dispatchEvent(event: OutboundAgentEvent): void {
    if (this.deps.isDisposed() || this.deps.store.isAclDegraded()) {
      return
    }
    if (!this.deps.store.isLoaded()) {
      if (this.deps.store.isConfigured()) {
        this.bufferStartupEvent(event)
        void this.deps.triggerLoad()
      }
      return
    }
    if (this.deps.store.getLoadFailureCode() !== null) {
      if (
        this.deps.store.isConfigured() &&
        (this.deps.hasActiveLoad() ||
          this.deps.now() - this.lastLoadRetryAt >= RECOVERY_COOLDOWN_MS)
      ) {
        if (!this.deps.hasActiveLoad()) {
          this.lastLoadRetryAt = this.deps.now()
        }
        this.bufferStartupEvent(event)
        void this.deps.triggerLoad()
      }
      return
    }
    this.dispatchLoadedEvent(event)
  }

  /** Flushes pre-load events inside the initial load lock before any later registration or edit commits. */
  flushStartupPendingEvents(): void {
    if (this.deps.isDisposed() || this.startupPendingEvents.length === 0) {
      return
    }
    for (const event of this.startupPendingEvents.splice(0)) {
      this.dispatchLoadedEvent(event)
    }
  }

  clearStartupPendingEvents(): void {
    this.startupPendingEvents.length = 0
  }

  clearPendingForSubscription(id: string): void {
    this.pendingRecoveryBySubscription.delete(id)
  }

  dispose(): void {
    this.startupPendingEvents.length = 0
    this.pendingRecoveryBySubscription.clear()
  }

  private bufferStartupEvent(event: OutboundAgentEvent): void {
    if (this.startupPendingEvents.length < MAX_STARTUP_EVENT_BUFFER) {
      this.startupPendingEvents.push(event)
    }
  }

  private dispatchLoadedEvent(event: OutboundAgentEvent): void {
    if (
      this.deps.isDisposed() ||
      this.deps.store.isAclDegraded() ||
      this.deps.store.getLoadFailureCode() !== null
    ) {
      return
    }
    const { deliverable, recoverable } = collectMatchingSubscriptions(
      this.deps.store.getCommittedSnapshot(),
      event,
      this.deps.isFenced
    )
    if (deliverable.length === 0 && recoverable.length === 0) {
      return
    }
    const rawBody = JSON.stringify(event)
    for (const record of deliverable) {
      this.deps.delivery.enqueue(record.id, record.generation, event.eventId, rawBody)
    }
    if (
      recoverable.length > 0 &&
      (this.secretRecoveryPromise !== null ||
        this.deps.now() - this.lastSecretRecoveryAt >= RECOVERY_COOLDOWN_MS)
    ) {
      // Pin matching subscription IDs and generations at observation time so later edits/registrations never receive past events.
      for (const record of recoverable) {
        let queue = this.pendingRecoveryBySubscription.get(record.id)
        if (!queue) {
          queue = []
          this.pendingRecoveryBySubscription.set(record.id, queue)
        }
        if (queue.length < MAX_PENDING_RECOVERY_PER_SUBSCRIPTION) {
          queue.push({ generation: record.generation, eventId: event.eventId, rawBody })
        }
      }
      void this.triggerSecretRecovery()
    }
  }

  private triggerSecretRecovery(): Promise<void> {
    if (this.secretRecoveryPromise) {
      return this.secretRecoveryPromise
    }
    this.lastSecretRecoveryAt = this.deps.now()
    const run = this.deps
      .withMutationLock(async () => {
        await this.deps.store.retryUnsealUnreadable()
        this.drainPinnedRecoveryEvents()
      })
      .catch((error) => {
        this.pendingRecoveryBySubscription.clear()
        console.warn('[outbound-webhooks] Secret recovery check failed:', error)
      })
      .finally(() => {
        if (this.secretRecoveryPromise === run) {
          this.secretRecoveryPromise = null
        }
      })
    this.secretRecoveryPromise = run
    return run
  }

  private drainPinnedRecoveryEvents(): void {
    if (this.deps.isDisposed() || this.pendingRecoveryBySubscription.size === 0) {
      return
    }
    const snapshot = this.deps.store.getCommittedSnapshot()
    const drained = [...this.pendingRecoveryBySubscription.entries()]
    this.pendingRecoveryBySubscription.clear()
    for (const [id, items] of drained) {
      const record = snapshot.get(id)
      if (!record || !isWebhookEffectivelyEnabled(record) || this.deps.isFenced(id)) {
        continue
      }
      for (const item of items) {
        if (record.generation === item.generation) {
          this.deps.delivery.enqueue(record.id, record.generation, item.eventId, item.rawBody)
        }
      }
    }
  }
}
