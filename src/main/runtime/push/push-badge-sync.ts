// Keeps the gateway's copy of this host's Needs-you count current; the gateway sums every host's count into the phone's icon badge.
import { randomUUID } from 'node:crypto'
import type {
  MobilePushRegistration,
  MobilePushRegisterInput
} from '../../../shared/notifications/mobile-push-contract'
import type { PushGatewayClient } from './push-gateway-client'
import { clearBadgeShare, deliverBadgeBatches, liveBadgeTargets } from './push-badge-delivery'
import {
  isLiveClearedIosBadgeRenewal,
  maxLiveBadgeExpiry,
  type PushDispatcherRegistry
} from './push-target-registry'
import {
  countNeedsYouForBadge,
  subscribeNeedsYouBadgeChanges,
  WaitingPanesTracker,
  type CachedBotSubtotal,
  type NeedsYouBadgeSource
} from './needs-you-badge-count'

// Coalesces a burst of state changes into one recount, under the gateway's per-host event quota.
const BADGE_SETTLE_MS = 1_000
const BADGE_RETRY_BASE_MS = 30_000
const BADGE_RETRY_MAX_MS = 10 * 60_000
// An older gateway refuses the badge kind; ask again later instead of on every change.
const BADGE_REFUSED_PAUSE_MS = 60 * 60_000
// Node setTimeout caps signed 32-bit delays at ~24.85 days; never wake earlier on idle hosts.
const BADGE_MAX_EXPIRY_MS = 2_147_483_647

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
  private readonly waitingPanes = new WaitingPanesTracker()
  private timer: { cancel: () => void; dueAt: number } | null = null
  private running = false
  private dirty = false
  private retryDelayMs = BADGE_RETRY_BASE_MS
  private backingOff = false
  private pausedUntil = 0
  private stopped = true
  /** Bumped on every start and stop, so work begun under an earlier run cannot send or record. */
  private generation = 0
  private unsubscribe: (() => void) | null = null
  private expiryTimer: { cancel: () => void } | null = null
  private nextExpiryAt: number | null = null
  /** Maximum expiresAt among live badge registrations; 0 means no live recipient. */
  private liveTargetExpiresAt = 0
  private cachedBotSubtotal: CachedBotSubtotal | undefined
  private botCountsGeneration = 0
  private botCountsInvalidatedAt = -Infinity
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
    this.generation++
    // A count that finished after stop() may have seeded panes nobody watched while stopped.
    this.waitingPanes.reset()
    this.refreshLiveTargetHorizon(Date.now())
    this.unsubscribe ??= subscribeNeedsYouBadgeChanges(this.runtime, {
      isActive: () => this.isActive(Date.now()),
      onChange: () => this.request(),
      getCachedBotSubtotal: () => this.cachedBotSubtotal,
      onBotSubtotalSnapshot: (subtotal) => this.acceptBotSubtotal(subtotal),
      onBotSubtotalInvalidated: () => this.invalidateBotSubtotal(),
      waitingPanes: this.waitingPanes
    })
    this.request()
  }

  private acceptBotSubtotal(subtotal: CachedBotSubtotal): void {
    if (
      subtotal.at > this.botCountsInvalidatedAt &&
      (!this.cachedBotSubtotal || subtotal.at >= this.cachedBotSubtotal.at)
    ) {
      this.cachedBotSubtotal = subtotal
      this.botCountsGeneration++
    }
  }

  private invalidateBotSubtotal(): void {
    this.cachedBotSubtotal = undefined
    this.botCountsGeneration++
    this.botCountsInvalidatedAt = Date.now()
  }

  stop(): void {
    this.stopped = true
    this.generation++
    this.unsubscribe?.()
    this.unsubscribe = null
    this.timer?.cancel()
    this.timer = null
    this.liveTargetExpiresAt = 0
    this.accepted.clear()
    this.clearTracking()
  }

  /** Push turned Off: zero this host's share of the phone badge once, then stop. Carries no content. */
  async stopForModeOff(): Promise<void> {
    this.stop()
    const generation = this.generation
    await clearBadgeShare({
      cancelled: () => this.generation !== generation,
      client: this.client,
      registry: this.registry,
      epoch: this.epoch,
      nextSeq: () => this.seq++
    })
  }

  noteRegistered(
    registrationId: string,
    input: MobilePushRegisterInput,
    previous: MobilePushRegistration | undefined
  ): void {
    const now = Date.now()
    if (input.filter.badge !== true) {
      this.accepted.delete(registrationId)
      this.refreshLiveTargetHorizon(now)
      return
    }
    const wasWatching = now < this.liveTargetExpiresAt
    this.refreshLiveTargetHorizon(now)
    // Clients that clear their iOS badge on open keep an unchanged count cached across live lease renewals.
    const renewsLiveCleared = isLiveClearedIosBadgeRenewal(registrationId, input, previous, now)
    if (renewsLiveCleared && this.accepted.has(registrationId)) {
      if (this.nextExpiryAt !== null && !this.expiryTimer) {
        this.scheduleExpiry(this.nextExpiryAt - now, now)
      }
      return
    }
    if (!wasWatching) {
      this.clearTracking()
    }
    if (!renewsLiveCleared) {
      this.accepted.delete(registrationId)
      if (this.running) {
        this.reregistered.add(registrationId)
      }
    }
    this.request()
  }

  /** Alert delivery retired one or more dead registrations; drop tracking immediately if none remain. */
  noteRegistrationsChanged(): void {
    this.refreshLiveTargetHorizon(Date.now())
  }

  /** The count or the set of registrations may have changed. */
  request(delayMs = BADGE_SETTLE_MS): void {
    const now = Date.now()
    const dueAt = now + delayMs
    // A change brings a pending send forward, but not a backoff after the gateway failed.
    if (this.stopped || (this.timer && (this.timer.dueAt <= dueAt || this.backingOff))) {
      return
    }
    if (now >= this.liveTargetExpiresAt) {
      this.refreshLiveTargetHorizon(now)
      if (now >= this.liveTargetExpiresAt) {
        return
      }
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

  private isActive(now: number): boolean {
    if (this.stopped || now < this.liveTargetExpiresAt) {
      return !this.stopped
    }
    if (
      this.liveTargetExpiresAt > 0 ||
      this.accepted.size > 0 ||
      this.waitingPanes.isSeeded() ||
      this.cachedBotSubtotal !== undefined
    ) {
      this.refreshLiveTargetHorizon(now)
    }
    return now < this.liveTargetExpiresAt
  }

  private refreshLiveTargetHorizon(now: number): void {
    this.liveTargetExpiresAt = maxLiveBadgeExpiry(this.registry.listDevices(), now)
    if (this.liveTargetExpiresAt === 0) {
      this.accepted.clear()
      this.clearTracking()
    }
  }

  private clearTracking(): void {
    this.reregistered.clear()
    this.waitingPanes.reset()
    this.cachedBotSubtotal = undefined
    this.botCountsGeneration++
    this.scheduleExpiry(undefined)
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
      this.reregistered.clear()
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

  private scheduleExpiry(nextExpiryMs: number | undefined, now = Date.now()): void {
    this.expiryTimer?.cancel()
    this.expiryTimer = null
    this.nextExpiryAt =
      nextExpiryMs === undefined ? null : now + Math.max(nextExpiryMs, BADGE_SETTLE_MS)
    if (
      this.stopped ||
      this.nextExpiryAt === null ||
      this.nextExpiryAt >= this.liveTargetExpiresAt
    ) {
      return
    }
    const delayMs = Math.min(this.nextExpiryAt - now, BADGE_MAX_EXPIRY_MS)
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
    const generation = this.generation
    const now = Date.now()
    this.reregistered.clear()
    if (now < this.pausedUntil) {
      return this.pausedUntil - now
    }
    const live = liveBadgeTargets(this.registry, now)
    this.liveTargetExpiresAt = live.reduce((max, t) => Math.max(max, t.registration.expiresAt), 0)
    const liveIds = new Set(live.map((target) => target.registration.registrationId))
    for (const registrationId of this.accepted.keys()) {
      if (!liveIds.has(registrationId)) {
        this.accepted.delete(registrationId)
      }
    }
    if (live.length === 0) {
      this.clearTracking()
      return null
    }
    const botGen = this.botCountsGeneration
    const { count, nextExpiryMs, botSubtotal } = await countNeedsYouForBadge(
      this.runtime,
      Date.now,
      { cachedBotSubtotal: this.cachedBotSubtotal, waitingPanes: this.waitingPanes }
    )
    if (this.stopped || Date.now() >= this.liveTargetExpiresAt) {
      this.refreshLiveTargetHorizon(Date.now())
      return null
    }
    if (this.botCountsGeneration === botGen) {
      this.cachedBotSubtotal = botSubtotal
    }
    this.scheduleExpiry(nextExpiryMs, Date.now())
    const stale = live.filter((t) => this.accepted.get(t.registration.registrationId) !== count)
    const outcome = await deliverBadgeBatches({
      client: this.client,
      registry: this.registry,
      accepted: this.accepted,
      reregistered: this.reregistered,
      stale,
      count,
      epoch: this.epoch,
      nextSeq: () => this.seq++,
      cancelled: () => this.stopped || this.generation !== generation
    })
    if (outcome === 'refused') {
      this.pausedUntil = now + BADGE_REFUSED_PAUSE_MS
      return BADGE_REFUSED_PAUSE_MS
    }
    if (stale.length > 0) {
      this.refreshLiveTargetHorizon(Date.now())
    }
    return outcome === 'retry' ? this.nextRetryDelay() : null
  }
}
