import {
  RELAY_HOST_CLOSE_REASON,
  type RelayHostCloseReason
} from '#shared/remote-runtime/relay/relay-host-close-reason'
import * as RelayStatus from '#shared/remote-runtime/relay/mobile-relay-status'
import { errorMessage } from '#shared/errors/error-message'
import type { RelayAccessTokenRefresh } from '../session-lifecycle/relay-session-broker-contract'

import { RelayHostProofTeamChangedError } from '../control-channel/relay-host-proof'
import { RetryAfterFloor } from '../../../network/retry-after-floor'
import { recordRelayHistory } from '../../../observability/relay-history'
import { shouldRetryRelayConnectionError } from '../director/relay-http-client'
import * as relayReadiness from './relay-readiness'
import { RelayRetrySchedule, RelaySuspendGate } from './relay-retry-schedule'
import { RelayLingerTimer } from './relay-linger-timer'
import type { CoordinatedRelayBroker, RelayReadiness } from './relay-coordinated-broker'
import * as relayIdentity from './relay-auth-identity'
import { sameRelayAccount } from './same-relay-account'

const TEAM_ASK_INTERVAL_MS = 5 * 60_000

type RelayAuthCoordinatorOptions = {
  /** `rejectedAccessToken`: the server refused it, so it must not be answered again if avoidable. */
  readContext: (rejectedAccessToken?: string) => Promise<relayIdentity.RelayAuthContext | null>
  hasDemand?: (context: relayIdentity.RelayAuthContext) => boolean
  openBroker: (input: {
    context: relayIdentity.RelayAuthContext
    isCurrent: () => boolean
    refreshAccessToken: (rejectedAccessToken?: string) => Promise<RelayAccessTokenRefresh>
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
  private unavailable: Omit<relayReadiness.RelayUnavailable, 'retryAt'> = {
    reason: 'control_not_active'
  }
  private readonly readinessWaiters = new relayReadiness.RelayReadinessWaiters()
  private activeReconcileEpoch: number | null = null
  /** Its account answer named a team Relay no longer has for it, so the next read asks the server. */
  private outdatedAccessToken: string | undefined
  // Everybody in a changed team finds out at once: each asks once per window, whatever the answer.
  private readonly nextTeamAsk = new RetryAfterFloor()
  private readonly suspendGate: RelaySuspendGate
  private stopped = false

  constructor(private readonly options: RelayAuthCoordinatorOptions) {
    this.retry = new RelayRetrySchedule(options.random)
    this.suspendGate = new RelaySuspendGate(this.retry, {
      canResume: () => !this.isBusyReconciling(),
      getActiveBroker: () => this.getActiveBroker(),
      onWakeReconcile: (identityKey) => this.beginReconcile(true, identityKey, true)
    })
  }

  private isBusyReconciling(): boolean {
    return (
      this.stopped ||
      this.pendingOwnerships.size > 0 ||
      this.activeReconcileEpoch === this.authEpoch
    )
  }

  reconcile(background = false): void {
    if (!background) {
      this.suspendGate.clear()
    }
    if (!this.suspendGate.deferIfSuspended(background)) {
      this.beginReconcile(true, undefined, background)
    }
  }

  private beginReconcile(
    resetRetry: boolean,
    expectedIdentityKey?: string,
    background = false
  ): void {
    if (this.stopped) {
      return
    }
    this.retry.cancel()
    if (resetRetry) {
      this.retry.reset()
    }
    const epoch = ++this.authEpoch
    this.invalidatePendingOwnerships()
    this.latestReconcile = this.reconcileEpoch(epoch, expectedIdentityKey, background)
  }

  // Name only auth loss to phones; quit/relaunch fences retain abrupt, cause-free closure.
  fenceAndCloseNow(hostCloseReason?: RelayHostCloseReason): void {
    ++this.authEpoch
    this.suspendGate.clear()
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
    if (status === 'offline') {
      recordRelayHistory('unavailable', this.unavailable.reason)
    }
    this.options.onStatus(
      status,
      RelayStatus.relayStatusCellUrl(status, this.ownership?.broker?.endpoint?.cellUrl),
      status === 'offline' || status === 'connecting' ? this.unavailable.clockOffsetMs : undefined,
      status === 'offline' ? this.unavailable.reason : undefined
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
    const alive = Boolean(this.getLiveBroker() || this.getActiveBroker()?.isRecovering?.())
    const busy = this.isBusyReconciling() || this.retry.pending || alive
    if (!busy && !this.suspendGate.shouldDeferEnsureLive()) {
      this.beginReconcile(false, undefined, true)
    }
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
    await this.readinessWaiters.waitForReady(waitMs, throughRecovery, {
      isDone: () => this.stopped || Boolean(this.getLiveBroker()),
      latestReconcile: () => this.latestReconcile,
      controlRecovery: () => this.getActiveBroker()?.controlRecovery,
      retryAt: () => this.retry.retryAt,
      retrySettled: () => this.retry.settled()
    })
    return this.readiness()
  }

  stop(): void {
    this.stopped = true
    this.suspendGate.stop()
    this.fenceAndCloseNow()
  }

  private async reconcileEpoch(
    epoch: number,
    expectedIdentityKey?: string,
    background = false
  ): Promise<void> {
    this.activeReconcileEpoch = epoch
    let retryIdentityKey: string | undefined
    let accessToken: string | undefined
    try {
      const outdated = this.nextTeamAsk.remainingMs() > 0 ? undefined : this.outdatedAccessToken
      if (outdated) {
        this.nextTeamAsk.set(TEAM_ASK_INTERVAL_MS)
      }
      const context = await this.options.readContext(outdated)
      if (!this.isEpochCurrent(epoch)) {
        return
      }
      this.outdatedAccessToken = undefined
      accessToken = context?.accessToken
      if (!context || !context.relayEntitled) {
        this.linger.cancel()
        this.retry.reset()
        this.invalidateOwnership(relayIdentity.authLossCloseReason(context))
        this.unavailable = { reason: context ? 'not_entitled' : 'signed_out' }
        this.publish('offline')
        return
      }
      const nextIdentityKey = relayIdentity.relayIdentityKey(context.identity)
      if (expectedIdentityKey && !sameRelayAccount(nextIdentityKey, expectedIdentityKey)) {
        this.retry.reset()
        this.unavailable = { reason: 'identity_changed' }
        this.publish('offline')
        return
      }
      // A connect still in flight at a mint deadline must not report an earlier sign-out.
      this.unavailable = relayReadiness.relayUnavailableAfterEntitledRead(this.unavailable)
      if (!this.hasDemand(context)) {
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
          // Ownership, not the epoch: a reconcile that keeps this broker must not refuse its renewal.
          refreshAccessToken: (rejectedAccessToken) =>
            relayIdentity.resolveRelayAccessTokenRefresh(
              this.options.readContext,
              nextIdentityKey,
              isCurrent,
              rejectedAccessToken
            )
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
      // An invite that expired asleep mid-open leaves no later reconcile to notice demand ended.
      if (!this.hasDemand(context)) {
        this.scheduleLinger(context, ownership)
        this.publish('standby')
        return
      }
      this.publish('registered')
    } catch (error) {
      if (!this.isEpochCurrent(epoch)) {
        return
      }
      if (error instanceof RelayHostProofTeamChangedError) {
        this.outdatedAccessToken = accessToken
      }
      const floorMs = relayReadiness.relayRetryFloorMs(error, this.retry.attempts)
      const hasWaiters = () => this.readinessWaiters.hasWaiters()
      const fg = !background || hasWaiters()
      if (!fg && this.suspendGate.deferErrorIfSuspended(floorMs, retryIdentityKey)) {
        return
      }
      const msg = errorMessage(error)
      console.warn('[relay] broker reconcile failed:', msg)
      this.unavailable = relayReadiness.relayUnavailableFor(error)
      this.publish('offline')
      if (shouldRetryRelayConnectionError(error)) {
        const current = () => this.isEpochCurrent(epoch)
        const retry = () => this.beginReconcile(false, retryIdentityKey, !hasWaiters())
        this.suspendGate.scheduleRetry(floorMs, current, retry, hasWaiters, retryIdentityKey)
      }
    } finally {
      if (this.activeReconcileEpoch === epoch) {
        this.activeReconcileEpoch = null
      }
    }
  }

  private invalidateOwnership(hostCloseReason?: RelayHostCloseReason): void {
    const ownership = this.ownership
    this.ownership = null
    if (ownership) {
      ownership.valid = false
      ownership.broker?.closeNow(hostCloseReason)
    }
  }

  private hasDemand(context: relayIdentity.RelayAuthContext): boolean {
    return this.options.hasDemand?.(context) ?? true
  }

  private scheduleLinger(
    context: relayIdentity.RelayAuthContext,
    ownership: BrokerOwnership
  ): void {
    this.linger.arm(this.options.lingerMs ?? 10 * 60_000, () => {
      if (this.ownership === ownership && ownership.valid && !this.hasDemand(context)) {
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
