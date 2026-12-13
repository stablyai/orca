import {
  RELAY_HOST_CLOSE_REASON,
  type RelayHostCloseReason
} from '../../../../shared/remote-runtime/relay/relay-host-close-reason'
import { relayStatusCellUrl } from '../../../../shared/remote-runtime/relay/mobile-relay-status'
import type * as RelayStatus from '../../../../shared/remote-runtime/relay/mobile-relay-status'
import type { RelayAccessTokenRefresh } from '../session-lifecycle/relay-session-broker-contract'

import { shouldRetryRelayConnectionError } from '../director/relay-http-client'
import {
  RelayReadinessWaiters,
  relayRetryFloorMs,
  relayUnavailableAfterEntitledRead,
  relayUnavailableFor,
  type RelayRecoveryWait,
  type RelayUnavailable
} from './relay-readiness'
import { RelayRetrySchedule } from './relay-retry-schedule'
import { RelayLingerTimer } from './relay-linger-timer'
import type { CoordinatedRelayBroker, RelayReadiness } from './relay-coordinated-broker'
import { authLossCloseReason, relayIdentityKey, type RelayAuthContext } from './relay-auth-identity'

type RelayAuthCoordinatorOptions = {
  readContext: (authOrigin?: string) => Promise<RelayAuthContext | null>
  hasDemand?: (context: RelayAuthContext) => boolean
  openBroker: (input: {
    context: RelayAuthContext
    isCurrent: () => boolean
    refreshAccessToken: (authOrigin?: string) => Promise<RelayAccessTokenRefresh>
  }) => Promise<CoordinatedRelayBroker>
  onStatus: RelayStatus.MobileRelayStatusPublisher
  lingerMs?: number
  random?: () => number
}

type BrokerOwnership = {
  identityKey: string
  broker: CoordinatedRelayBroker | null
  valid: boolean
}

export class RelayAuthCoordinator {
  private authEpoch = 0
  private ownership: BrokerOwnership | null = null
  private readonly pendingOwnerships = new Set<BrokerOwnership>()
  private latestReconcile: Promise<void> = Promise.resolve()
  private readonly linger = new RelayLingerTimer()
  private readonly retry: RelayRetrySchedule
  private unavailable: Omit<RelayUnavailable, 'retryAt'> = { reason: 'control_not_active' }
  private readonly readinessWaiters = new RelayReadinessWaiters()
  private stopped = false

  constructor(private readonly options: RelayAuthCoordinatorOptions) {
    this.retry = new RelayRetrySchedule(options.random)
  }

  reconcile(): void {
    this.beginReconcile(true)
  }

  private beginReconcile(resetRetry: boolean, expectedIdentityKey?: string): void {
    if (this.stopped) {
      return
    }
    this.retry.cancel()
    if (resetRetry) {
      this.retry.reset()
    }
    const epoch = ++this.authEpoch
    this.invalidatePendingOwnerships()
    this.latestReconcile = this.reconcileEpoch(epoch, expectedIdentityKey)
  }

  // Name only auth loss to phones; quit/relaunch fences retain abrupt, cause-free closure.
  fenceAndCloseNow(hostCloseReason?: RelayHostCloseReason): void {
    ++this.authEpoch
    this.linger.cancel()
    this.retry.cancel()
    this.retry.reset()
    this.invalidatePendingOwnerships()
    this.invalidateOwnership(hostCloseReason)
    this.unavailable = {
      reason:
        hostCloseReason === RELAY_HOST_CLOSE_REASON.SIGNED_OUT ? 'signed_out' : 'control_not_active'
    }
    this.readinessWaiters.releaseAll()
    this.publish('offline')
  }

  // Derive the cell from ownership so coordinator republishes cannot blank the broker's announced cell.
  private publish(status: RelayStatus.MobileRelayStatus): void {
    this.options.onStatus(
      status,
      relayStatusCellUrl(status, this.ownership?.broker?.endpoint?.cellUrl),
      status === 'offline' || status === 'connecting' ? this.unavailable.clockOffsetMs : undefined
    )
  }

  getActiveBroker(): CoordinatedRelayBroker | null {
    return this.ownership?.valid ? this.ownership.broker : null
  }

  // Valid ownership can outlive control death; unknown liveness remains usable.
  getLiveBroker(): CoordinatedRelayBroker | null {
    const broker = this.getActiveBroker()
    return broker && (broker.isLive?.() ?? true) ? broker : null
  }

  // Revive untimed failures without disturbing live brokers, scheduled retries or in-flight opens.
  // A recovering pool retries against the director alone; a rebuild would add an API round trip.
  ensureLive(): void {
    if (this.stopped || this.retry.pending || this.pendingOwnerships.size > 0) {
      return
    }
    const broker = this.getActiveBroker()
    if (broker && ((broker.isLive?.() ?? true) || broker.isRecovering?.())) {
      return
    }
    this.beginReconcile(false)
  }

  readiness(): RelayReadiness {
    const broker = this.getLiveBroker()
    // A broker whose control dropped knows the real cause (e.g. its close code); prefer it.
    const controlFailure = this.getActiveBroker()?.controlRecovery?.controlFailure
    const unavailable = controlFailure ? { reason: controlFailure } : this.unavailable
    return broker
      ? { ready: true, broker }
      : { ready: false, ...unavailable, retryAt: this.retry.retryAt }
  }

  // Wait through scheduled cold-start recovery when budget permits; fences release immediately.
  // throughRecovery: false answers at once while a live broker's control is reconnecting.
  async waitForReadiness(waitMs: number, throughRecovery = true): Promise<RelayReadiness> {
    const deadline = Date.now() + waitMs
    // Pull a backed-off reconnect forward once per wait, never into a loop against the director.
    let recoveryWait: RelayRecoveryWait = throughRecovery ? 'expedite' : 'none'
    while (!this.stopped && !this.getLiveBroker()) {
      const pending = this.latestReconcile
      if (!(await this.readinessWaiters.until(pending, deadline))) {
        break
      }
      if (pending !== this.latestReconcile) {
        continue
      }
      const recovery = this.getActiveBroker()?.controlRecovery
      if (recovery?.isRecovering()) {
        if (!(await this.readinessWaiters.untilAttempt(recovery, deadline, recoveryWait))) {
          break
        }
        recoveryWait = 'wait'
        continue
      }
      const retryAt = this.retry.retryAt
      if (this.getLiveBroker() || retryAt === null || retryAt > deadline) {
        break
      }
      const retried = await this.readinessWaiters.until(this.retry.settled(), deadline)
      if (!retried || pending === this.latestReconcile) {
        break
      }
    }
    return this.readiness()
  }

  stop(): void {
    this.stopped = true
    this.fenceAndCloseNow()
  }

  private async reconcileEpoch(epoch: number, expectedIdentityKey?: string): Promise<void> {
    let retryIdentityKey: string | undefined
    try {
      const context = await this.options.readContext()
      if (!this.isEpochCurrent(epoch)) {
        return
      }
      if (!context || !context.relayEntitled) {
        this.linger.cancel()
        this.retry.reset()
        this.invalidateOwnership(authLossCloseReason(context))
        this.unavailable = { reason: context ? 'not_entitled' : 'signed_out' }
        this.publish('offline')
        return
      }
      const nextIdentityKey = relayIdentityKey(context.identity)
      if (expectedIdentityKey && nextIdentityKey !== expectedIdentityKey) {
        this.retry.reset()
        this.unavailable = { reason: 'identity_changed' }
        this.publish('offline')
        return
      }
      // A connect still in flight at a mint deadline must not report an earlier sign-out.
      this.unavailable = relayUnavailableAfterEntitledRead(this.unavailable)
      if (!(this.options.hasDemand?.(context) ?? true)) {
        this.retry.reset()
        if (this.ownership?.valid && this.ownership.identityKey !== nextIdentityKey) {
          this.linger.cancel()
          this.invalidateOwnership()
        } else if (this.ownership?.valid) {
          this.scheduleLinger(context, this.ownership)
        }
        this.publish('standby')
        return
      }
      this.linger.cancel()
      const kept =
        this.ownership?.valid && this.ownership.identityKey === nextIdentityKey
          ? this.ownership.broker
          : null
      // A trusted pool retry keeps its broker, as ensureLive does: a rebuild loses its close cause.
      if (kept?.isRecovering?.()) {
        this.retry.reset()
        return
      }
      if (kept && (kept.isLive?.() ?? true)) {
        this.retry.reset()
        this.unavailable = { reason: 'control_not_active' }
        this.publish('registered')
        return
      }
      retryIdentityKey = nextIdentityKey
      this.invalidateOwnership()
      this.publish('connecting')
      const ownership: BrokerOwnership = {
        identityKey: nextIdentityKey,
        broker: null,
        valid: true
      }
      this.pendingOwnerships.add(ownership)
      const isCurrent = (): boolean =>
        ownership.valid &&
        !this.stopped &&
        (ownership.broker ? this.ownership === ownership : this.isEpochCurrent(epoch))
      let broker: CoordinatedRelayBroker
      try {
        broker = await this.options.openBroker({
          context,
          isCurrent,
          refreshAccessToken: this.refreshAccessToken.bind(this, ownership, nextIdentityKey)
        })
      } finally {
        this.pendingOwnerships.delete(ownership)
      }
      ownership.broker = broker
      if (!this.isEpochCurrent(epoch) || !ownership.valid) {
        broker.closeNow()
        return
      }
      this.ownership = ownership
      this.retry.reset()
      this.unavailable = { reason: 'control_not_active' }
      this.publish('registered')
    } catch (error) {
      if (this.isEpochCurrent(epoch)) {
        console.warn(
          '[relay] broker reconcile failed:',
          error instanceof Error ? error.message : String(error)
        )
        this.unavailable = relayUnavailableFor(error)
        this.publish('offline')
        if (shouldRetryRelayConnectionError(error)) {
          const retryAfterMs = relayRetryFloorMs(error, this.retry.attempts)
          this.scheduleRetry(epoch, retryIdentityKey, retryAfterMs)
        }
      }
    }
  }

  private scheduleRetry(epoch: number, expectedIdentityKey?: string, retryAfterMs = 0): void {
    if (!this.isEpochCurrent(epoch)) {
      return
    }
    this.retry.schedule(retryAfterMs, () => {
      if (this.isEpochCurrent(epoch)) {
        // Retry still re-reads entitlement and demand; the timer grants no authority.
        this.beginReconcile(false, expectedIdentityKey)
      }
    })
  }

  private async refreshAccessToken(
    ownership: { valid: boolean },
    expectedIdentityKey: string,
    authOrigin?: string
  ): Promise<RelayAccessTokenRefresh> {
    if (!ownership.valid || this.stopped) {
      return { accessToken: null }
    }
    const epoch = this.authEpoch
    const context = await this.options.readContext(authOrigin)
    if (!ownership.valid || !this.isEpochCurrent(epoch)) {
      return { accessToken: null }
    }
    if (!context?.relayEntitled || relayIdentityKey(context.identity) !== expectedIdentityKey) {
      return { accessToken: null, hostCloseReason: authLossCloseReason(context) }
    }
    return { accessToken: context.accessToken }
  }

  private invalidateOwnership(hostCloseReason?: RelayHostCloseReason): void {
    const ownership = this.ownership
    this.ownership = null
    if (ownership) {
      ownership.valid = false
      ownership.broker?.closeNow(hostCloseReason)
    }
  }

  private scheduleLinger(context: RelayAuthContext, ownership: BrokerOwnership): void {
    this.linger.arm(this.options.lingerMs ?? 10 * 60_000, () => {
      if (
        this.ownership === ownership &&
        ownership.valid &&
        !(this.options.hasDemand?.(context) ?? true)
      ) {
        this.invalidateOwnership()
        this.publish('standby')
      }
    })
  }

  private invalidatePendingOwnerships(): void {
    for (const ownership of this.pendingOwnerships) {
      ownership.valid = false
    }
    this.pendingOwnerships.clear()
  }

  private isEpochCurrent(epoch: number): boolean {
    return !this.stopped && this.authEpoch === epoch
  }
}
