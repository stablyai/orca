import type { OutboundAgentEvent } from '#shared/outbound-webhooks/outbound-webhook-types'
import type { OutboundWebhookDeliveryEngine } from './outbound-webhook-delivery'
import {
  collectMatchingSubscriptions,
  isWebhookEffectivelyEnabled
} from './outbound-webhook-mutations'
import type { OutboundWebhookStore } from './outbound-webhook-store'

const MAX_STARTUP_EVENT_BUFFER = 100
const MAX_PENDING_RECOVERY_PER_SUBSCRIPTION = 100
const RECOVERY_COOLDOWN_MS = 5_000

type PinnedRecoveryEvent = {
  generation: number
  eventId: string
  rawBody: string
}

type SubscriptionRecoveryState = {
  queue: PinnedRecoveryEvent[]
  inFlight: Promise<void> | null
  lastAttemptAt: number
}

/** Routes lifecycle events per subscription with strict FIFO ordering and isolated per-subscription secret recovery. */
export class OutboundWebhookEventRouter {
  private readonly startupPendingEvents: OutboundAgentEvent[] = []
  private readonly recoveryBySubscription = new Map<string, SubscriptionRecoveryState>()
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
      unsealSubscription: (id: string) => Promise<void>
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
      if (!record.enabled || record.revoked || this.deps.isFenced(record.id)) {
        continue
      }
      if (isWebhookEffectivelyEnabled(record)) {
        return true
      }
      if (this.canRecoverSubscription(record.id)) {
        return true
      }
    }
    return false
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

  /** Flushes pre-load events inside the initial structure-load lock before any later registration or edit commits. */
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

  /** Synchronously drains any observation-pinned events the instant a subscription becomes deliverable (from any caller). */
  drainIfDeliverable(id: string): void {
    if (this.deps.isDisposed() || this.deps.store.isAclDegraded()) {
      return
    }
    const state = this.recoveryBySubscription.get(id)
    if (!state || state.queue.length === 0) {
      return
    }
    const record = this.deps.store.getCommittedSnapshot().get(id)
    if (!record || !isWebhookEffectivelyEnabled(record) || this.deps.isFenced(id)) {
      return
    }
    const items = state.queue.splice(0)
    for (const item of items) {
      if (record.generation === item.generation) {
        this.deps.delivery.enqueue(record.id, record.generation, item.eventId, item.rawBody)
      }
    }
    if (!state.inFlight && state.queue.length === 0) {
      this.recoveryBySubscription.delete(id)
    }
  }

  clearPendingForSubscription(id: string): void {
    const state = this.recoveryBySubscription.get(id)
    if (!state) {
      return
    }
    state.queue.length = 0
    this.recoveryBySubscription.delete(id)
  }

  dispose(): void {
    this.startupPendingEvents.length = 0
    this.recoveryBySubscription.clear()
  }

  private canRecoverSubscription(id: string): boolean {
    const state = this.recoveryBySubscription.get(id)
    if (!state) {
      return true
    }
    return state.inFlight !== null || this.deps.now() - state.lastAttemptAt >= RECOVERY_COOLDOWN_MS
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
      // Preserve strict per-subscription FIFO order if an earlier event was pinned during recovery.
      this.drainIfDeliverable(record.id)
      this.deps.delivery.enqueue(record.id, record.generation, event.eventId, rawBody)
    }
    for (const record of recoverable) {
      if (!this.canRecoverSubscription(record.id)) {
        continue
      }
      let state = this.recoveryBySubscription.get(record.id)
      if (!state) {
        state = { queue: [], inFlight: null, lastAttemptAt: Number.NEGATIVE_INFINITY }
        this.recoveryBySubscription.set(record.id, state)
      }
      if (state.queue.length < MAX_PENDING_RECOVERY_PER_SUBSCRIPTION) {
        state.queue.push({ generation: record.generation, eventId: event.eventId, rawBody })
      }
      this.triggerSubscriptionRecovery(record.id, state)
    }
  }

  private triggerSubscriptionRecovery(id: string, state: SubscriptionRecoveryState): void {
    if (state.inFlight) {
      return
    }
    state.lastAttemptAt = this.deps.now()
    const run = this.deps
      .unsealSubscription(id)
      .then(() => {
        this.drainIfDeliverable(id)
        // Drop unrecovered entries after a failed attempt so stale events do not burst much later.
        const live = this.deps.store.getCommittedSnapshot().get(id)
        if (!live || !isWebhookEffectivelyEnabled(live)) {
          state.queue.length = 0
        }
      })
      .catch((error) => {
        state.queue.length = 0
        console.warn('[outbound-webhooks] Secret recovery check failed:', error)
      })
      .finally(() => {
        if (state.inFlight === run) {
          state.inFlight = null
        }
        // Drop map entries for subscriptions that were deleted while recovery was in flight.
        if (
          this.recoveryBySubscription.get(id) === state &&
          !this.deps.store.getCommittedSnapshot().has(id)
        ) {
          this.recoveryBySubscription.delete(id)
        }
      })
    state.inFlight = run
  }
}
