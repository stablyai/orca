// Keeps the gateway's copy of this host's Needs-you count current; the gateway sums every host's count into the phone's icon badge.
import { randomUUID } from 'node:crypto'
import type {
  MobilePushRegistration,
  MobilePushRegisterInput
} from '../../../shared/notifications/mobile-push-contract'
import { mobilePushTokenDigest } from './push-token-digest'
import type { PushGatewayClient } from './push-gateway-client'
import {
  dropDeadPushRegistrations,
  livePushTargets,
  MAX_REGISTRATIONS_PER_SEND,
  type PushDispatcherRegistry
} from './push-dispatcher'
import {
  countNeedsYouForBadge,
  subscribeNeedsYouBadgeChanges,
  type NeedsYouBadgeSource
} from './needs-you-badge-count'

// Coalesces a burst of state changes into one recount, under the gateway's per-host event quota.
const BADGE_SETTLE_MS = 1_000
const BADGE_RETRY_BASE_MS = 30_000
const BADGE_RETRY_MAX_MS = 10 * 60_000
// An older gateway refuses the badge kind; ask again later instead of on every change.
const BADGE_REFUSED_PAUSE_MS = 60 * 60_000
// Cap expiry wakeups to 24h so setTimeout stays well within Node's 32-bit delay limit.
const BADGE_MAX_EXPIRY_MS = 24 * 60 * 60_000

type PushBadgeSyncOptions = {
  client: Pick<PushGatewayClient, 'send'>
  registry: PushDispatcherRegistry
  runtime: NeedsYouBadgeSource
}

export class PushBadgeSync {
  private readonly epoch = randomUUID()
  private seq = 0
  /** The count the gateway holds for each registration. */
  private readonly accepted = new Map<string, number>()
  /** Re-registered during the current send, so its answer must not count as delivered. */
  private readonly reregistered = new Set<string>()
  private timer: { cancel: () => void; dueAt: number } | null = null
  private running = false
  private dirty = false
  private retryDelayMs = BADGE_RETRY_BASE_MS
  private backingOff = false
  private pausedUntil = 0
  private stopped = true
  private unsubscribe: (() => void) | null = null
  private expiryTimer: { cancel: () => void } | null = null
  private unverifiedWaitingPanes: ReadonlySet<string> | undefined
  private readonly client: Pick<PushGatewayClient, 'send'>
  private readonly registry: PushDispatcherRegistry
  private readonly runtime: PushBadgeSyncOptions['runtime']

  constructor(options: PushBadgeSyncOptions) {
    this.client = options.client
    this.registry = options.registry
    this.runtime = options.runtime
  }

  start(): void {
    this.stopped = false
    this.unsubscribe ??= subscribeNeedsYouBadgeChanges(
      this.runtime,
      () => this.request(),
      (paneKey) => this.unverifiedWaitingPanes?.has(paneKey) === true
    )
    this.request()
  }

  stop(): void {
    this.stopped = true
    this.unsubscribe?.()
    this.unsubscribe = null
    this.timer?.cancel()
    this.timer = null
    this.expiryTimer?.cancel()
    this.expiryTimer = null
  }

  noteRegistered(
    registrationId: string,
    input: MobilePushRegisterInput,
    previous: MobilePushRegistration | undefined
  ): void {
    // The iOS app just cleared its icon. Renewing a live lease must keep an unchanged count cached.
    const renewsLiveIosBadge =
      input.platform === 'ios' &&
      previous?.registrationId === registrationId &&
      previous.filter.badge === true &&
      previous.expiresAt > Date.now() &&
      previous.tokenDigest === mobilePushTokenDigest(input)
    if (!renewsLiveIosBadge) {
      this.accepted.delete(registrationId)
      this.reregistered.add(registrationId)
    }
    this.request()
  }

  /** The count or the set of registrations may have changed. */
  request(delayMs = BADGE_SETTLE_MS): void {
    const dueAt = Date.now() + delayMs
    // A change brings a pending send forward, but not a backoff after the gateway failed.
    if (this.stopped || (this.timer && (this.timer.dueAt <= dueAt || this.backingOff))) {
      return
    }
    this.timer?.cancel()
    const timer = setTimeout(() => {
      this.timer = null
      void this.flush()
    }, delayMs)
    // Why: a pending badge update must never hold the app open at quit.
    timer.unref?.()
    this.timer = { cancel: () => clearTimeout(timer), dueAt }
  }

  private async flush(): Promise<void> {
    if (this.running) {
      this.dirty = true
      return
    }
    this.running = true
    let backoffMs: number | null
    try {
      backoffMs = await this.sendChangedCount()
    } catch (error) {
      console.warn('[push] Failed to send the Needs You badge count:', error)
      backoffMs = this.nextRetryDelay()
    } finally {
      this.running = false
    }
    this.backingOff = backoffMs !== null
    if (backoffMs === null) {
      this.retryDelayMs = BADGE_RETRY_BASE_MS
    } else {
      // A write during the failed send may have armed a short timer; the backoff replaces it.
      this.timer?.cancel()
      this.timer = null
      this.request(backoffMs)
    }
    if (this.dirty) {
      this.dirty = false
      this.request()
    }
  }

  private scheduleExpiry(nextExpiryMs: number | undefined): void {
    this.expiryTimer?.cancel()
    this.expiryTimer = null
    if (this.stopped || nextExpiryMs === undefined) {
      return
    }
    const delayMs = Math.min(Math.max(nextExpiryMs, BADGE_SETTLE_MS), BADGE_MAX_EXPIRY_MS)
    const timer = setTimeout(() => {
      this.expiryTimer = null
      this.request(0)
    }, delayMs)
    timer.unref?.()
    this.expiryTimer = { cancel: () => clearTimeout(timer) }
  }

  private nextRetryDelay(): number {
    const delayMs = this.retryDelayMs
    this.retryDelayMs = Math.min(delayMs * 2, BADGE_RETRY_MAX_MS)
    return delayMs
  }

  /** Null when every registration holds the current count; otherwise how long to back off. */
  private async sendChangedCount(): Promise<number | null> {
    const now = Date.now()
    this.reregistered.clear()
    if (now < this.pausedUntil) {
      return this.pausedUntil - now
    }
    const live = livePushTargets(this.registry.listDevices(), now).filter(
      (target) => target.registration.filter.badge === true
    )
    const liveIds = new Set(live.map((target) => target.registration.registrationId))
    for (const registrationId of this.accepted.keys()) {
      if (!liveIds.has(registrationId)) {
        this.accepted.delete(registrationId)
      }
    }
    if (live.length === 0) {
      this.scheduleExpiry(undefined)
      return null
    }
    const { count, nextExpiryMs, unverifiedWaitingPanes } = await countNeedsYouForBadge(
      this.runtime
    )
    this.unverifiedWaitingPanes = unverifiedWaitingPanes
    this.scheduleExpiry(nextExpiryMs)
    const stale = live.filter(
      (target) => this.accepted.get(target.registration.registrationId) !== count
    )
    let retry = false
    for (let start = 0; start < stale.length; start += MAX_REGISTRATIONS_PER_SEND) {
      const batch = stale.slice(start, start + MAX_REGISTRATIONS_PER_SEND)
      // The gateway may store this count even when its push fails, so the old one is no longer known.
      for (const target of batch) {
        this.accepted.delete(target.registration.registrationId)
      }
      const result = await this.client.send({
        registrationIds: batch.map((target) => target.registration.registrationId),
        notification: {
          kind: 'badge',
          badge: count,
          notificationEpoch: this.epoch,
          notificationSeq: this.seq++,
          source: 'agent-task-complete',
          agentState: null,
          title: 'Orca',
          body: ''
        }
      })
      if (!result.ok) {
        if (result.reason === 'rejected') {
          this.pausedUntil = now + BADGE_REFUSED_PAUSE_MS
          return BADGE_REFUSED_PAUSE_MS
        }
        retry = true
        continue
      }
      for (const entry of result.results) {
        if (entry.status === 'queued') {
          if (!this.reregistered.has(entry.registrationId)) {
            this.accepted.set(entry.registrationId, count)
          }
        } else if (entry.status !== 'dead') {
          retry = true
        }
      }
      dropDeadPushRegistrations(this.registry, batch, result.results)
    }
    return retry ? this.nextRetryDelay() : null
  }
}
