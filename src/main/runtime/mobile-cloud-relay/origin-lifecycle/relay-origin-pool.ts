import { RelayOriginRetirement } from './relay-origin-retirement'
import type { RelayOriginPoolOptions } from './relay-origin-pool-options'
import { RelayControlOrigin } from './relay-control-origin'
import { RelayHostProofTeamChangedError } from '../control-channel/relay-host-proof'
import type { RelayControlClient } from '../control-channel/relay-control-client'
import type { RelayDrainMessage } from '../control-channel/relay-control-protocol'
import type { RelayHostCloseReason } from '#shared/remote-runtime/relay/relay-host-close-reason'
import { errorMessage } from '#shared/errors/error-message'
import {
  RelayHttpError,
  requestRelayAssignment,
  type RelayAssignment
} from '../director/relay-http-client'
import { isRefusedAssignment, RelayControlRotation } from './relay-control-rotation'
import { RelayRecoveryEpisode } from './relay-recovery-episode'
import { RelayReconnectPacing, type RelayReconnectCause } from './relay-reconnect-pacing'
import { RelayRecoveryAuthorization } from './relay-recovery-authorization'

// Replacing a control that still works keeps the old origin for a minute so phones mid-session on it are not cut off.
const LIVE_CONTROL_DRAIN_GRACE_MS = 60_000
// Renewals wait no longer than this for the director; a later answer serves the next one.
const REFUSED_EPOCH_ASK_WAIT_MS = 5_000

function resolveDirector(graceMs: number): RelayDrainMessage {
  return { type: 'drain', graceMs, recovery: 'resolve-director' }
}

export class RelayOriginPool {
  private activeOrigin: RelayControlOrigin | null = null
  private readonly origins = new Set<RelayControlOrigin>()
  private readonly retirement = new RelayOriginRetirement(
    () => this.activeOrigin,
    (origin) => {
      this.origins.delete(origin)
    }
  )
  private readonly drainingOrigins = this.retirement.draining
  private readonly basisOrigins = this.retirement.basis
  private assignment: RelayAssignment | null = null
  private deferredAssignment: RelayAssignment | null = null
  private relayJwt: string | null = null
  private readonly rotation: RelayControlRotation
  private rotationPromise: Promise<void> | null = null
  private readonly pacing: RelayReconnectPacing
  private readonly recovery = new RelayRecoveryEpisode()
  private readonly authorization: RelayRecoveryAuthorization
  private closed = false

  constructor(private readonly options: RelayOriginPoolOptions) {
    this.pacing = new RelayReconnectPacing(options.random)
    this.authorization = new RelayRecoveryAuthorization(options.renewAuthorization)
    this.rotation = new RelayControlRotation({
      ...options,
      current: () => this.activeOrigin,
      available: () => this.isCurrent(),
      token: () => this.relayJwt,
      assignment: () => this.assignment,
      busy: () => Boolean(this.rotationPromise),
      replaceRefusedAssignment: (origin) => this.replaceRefusedAssignment(origin)
    })
  }

  get activeAssignment(): RelayAssignment | null {
    return this.assignment
  }

  get activeControl(): RelayControlClient | null {
    return this.activeOrigin?.availableControl ?? null
  }

  controlForBasis(basisConnId: string): RelayControlClient | null {
    return this.basisOrigins.get(basisConnId)?.availableControl ?? null
  }

  hasLiveControl(): boolean {
    return this.activeOrigin?.hasLiveControl() ?? false
  }

  isRecovering(): boolean {
    const retrying = Boolean(this.rotationPromise || this.pacing.retry.pending)
    return this.isCurrent() && retrying && this.recovery.trusted
  }

  /** Why the control went down (close code or failed recovery), while it is not live. */
  get controlFailure(): RelayRecoveryEpisode['failure'] {
    return this.hasLiveControl() ? null : this.recovery.failure
  }

  /** Settles once the in-flight or scheduled recovery attempt ends, either way, or the pool closes. */
  recoveryAttemptSettled(signal?: AbortSignal): Promise<void> {
    return this.isRecovering() ? this.recovery.nextAttemptEnd(signal) : Promise.resolve()
  }

  expediteRecovery(): boolean {
    return this.isRecovering() && this.pacing.runNow()
  }

  get recoveryRetryAt(): number | null {
    return this.rotationPromise ? this.pacing.firstAttemptAt : this.pacing.retry.retryAt
  }

  applyAssignmentMetadata(assignment: RelayAssignment): boolean {
    const current = this.assignment
    if (!this.isCurrent() || !current || assignment.assignmentEpoch < current.assignmentEpoch) {
      return false
    }
    if (assignment.assignmentEpoch > current.assignmentEpoch || this.rotationPromise) {
      if (
        !this.deferredAssignment ||
        assignment.assignmentEpoch >= this.deferredAssignment.assignmentEpoch
      ) {
        this.deferredAssignment = assignment
      }
      return true
    }
    if (assignment.cellUrl !== current.cellUrl) {
      return false
    }
    this.assignment = assignment
    this.activeOrigin?.updateAssignment(assignment)
    return true
  }

  async openInitial(assignment: RelayAssignment, relayJwt: string): Promise<void> {
    this.assignment = assignment
    this.relayJwt = relayJwt
    const origin = this.createOrigin(assignment, relayJwt)
    this.origins.add(origin)
    await origin.open()
    this.assertCurrent()
    this.activeOrigin = origin
    this.pacing.connected()
    this.rotation.schedule()
  }

  refreshAuthorization(relayJwt: string): void {
    this.relayJwt = relayJwt
    this.authorization.renewed()
    for (const origin of this.origins) {
      origin.refreshAuthorization(relayJwt)
    }
  }

  closeNow(hostCloseReason?: RelayHostCloseReason): void {
    if (this.closed) {
      return
    }
    this.closed = true
    this.rotation.cancel()
    this.pacing.cancel()
    this.retirement.clear()
    for (const origin of this.origins) {
      origin.closeNow(hostCloseReason)
    }
    this.origins.clear()
    this.activeOrigin = null
    this.recovery.attemptEnded()
  }

  private createOrigin(assignment: RelayAssignment, relayJwt: string): RelayControlOrigin {
    return new RelayControlOrigin({
      ...this.options,
      assignment,
      relayJwt,
      onConnectionOwned: (connectionId, origin) => {
        if (this.isCurrent() && this.origins.has(origin)) {
          this.basisOrigins.set(connectionId, origin)
        }
      },
      onConnectionReleased: (connectionId, origin) => {
        if (this.basisOrigins.get(connectionId) === origin) {
          this.basisOrigins.delete(connectionId)
        }
        this.retirement.maybeClose(origin)
      },
      onDrain: (origin, message) => this.handleDrain(origin, message, { kind: 'drain' }),
      onDataPathUnhealthy: (origin) => this.handleDataPathUnhealthy(origin),
      onPendingChanged: (origin) => this.retirement.maybeClose(origin),
      onClose: (origin, code) => {
        if (origin === this.activeOrigin && this.isCurrent()) {
          this.recovery.controlClosed(code)
          this.authorization.noteClose(code)
          this.options.onStatus('offline')
          this.handleDrain(origin, resolveDirector(0), { kind: 'close', code })
        }
      }
    })
  }

  private handleDataPathUnhealthy(origin: RelayControlOrigin): void {
    if (origin !== this.activeOrigin || !this.pacing.allowDataPathRecovery()) {
      return
    }
    console.warn(`[relay] data attaches failing; asking director again cell=${origin.cellUrl}`)
    this.handleDrain(origin, resolveDirector(LIVE_CONTROL_DRAIN_GRACE_MS), { kind: 'data-path' })
  }

  // cause is null for a scheduled retry, which continues the episode its cause started.
  private handleDrain(
    origin: RelayControlOrigin,
    message: RelayDrainMessage,
    cause: RelayReconnectCause | null
  ): void {
    if (!this.isCurrent() || !this.origins.has(origin)) {
      return
    }
    if (!this.retirement.adopt(origin, message)) {
      return
    }
    this.options.onStatus('draining')
    // Also while a replacement is being seated: the coordinator must not rebuild over it.
    this.recovery.begin()
    if (!this.rotationPromise && !this.pacing.retry.pending) {
      this.rotationPromise = this.resolveDrainTarget(origin, message, cause).finally(() => {
        this.rotationPromise = null
        this.recovery.attemptEnded()
      })
    }
  }

  private async resolveDrainTarget(
    origin: RelayControlOrigin,
    message: RelayDrainMessage,
    cause: RelayReconnectCause | null
  ): Promise<void> {
    let answeredCellUrl: string | null = null
    try {
      if (cause) {
        this.authorization.beginEpisode()
        // Starts the episode synchronously, before handleDrain returns.
        await this.pacing.waitFirstAttempt(this.pacing.begin(cause))
        this.assertCurrent()
      }
      // A failover or rotation rebind (whose 4408 on the old socket started this) restored the
      // control meanwhile; asking the director now would only displace a working control.
      if (this.pacing.closeCaused && origin === this.activeOrigin && origin.hasLiveControl()) {
        this.drainingOrigins.delete(origin)
        this.options.onStatus('registered')
        this.recovery.succeeded()
        return
      }
      await this.authorization.renewIfStale(() => this.assertCurrent())
      if (!this.relayJwt) {
        throw new Error('relay_authorization_unavailable')
      }
      const preferredRegion = await this.options.resolvePreferredRegion?.().catch(() => undefined)
      this.assertCurrent()
      let assignment = await this.askDirector(this.relayJwt, { preferredRegion })
      this.assertCurrent()
      if (
        this.deferredAssignment &&
        this.deferredAssignment.assignmentEpoch > assignment.assignmentEpoch
      ) {
        assignment = this.deferredAssignment
      }
      this.deferredAssignment = null
      answeredCellUrl = assignment.cellUrl
      if (assignment.cellUrl === origin.cellUrl) {
        let rebound = false
        try {
          await origin.rebind(this.relayJwt, assignment)
          rebound = true
        } catch {
          // A restarted cell lost the resume secret; failed rebind must recover with a fresh generation.
          this.pacing.degraded = true
          await this.activateTarget(origin, assignment, this.relayJwt, message.graceMs)
        }
        if (rebound) {
          this.assertCurrent()
          this.activeOrigin = origin
          this.assignment = assignment
          this.drainingOrigins.delete(origin)
        }
      } else {
        await this.activateTarget(origin, assignment, this.relayJwt, message.graceMs)
      }
      this.options.onStatus('registered')
      this.recovery.succeeded()
      // The backoff resets at the next episode, and only if this connection proves stable.
      this.pacing.connected()
      this.rotation.schedule()
    } catch (error) {
      if (this.isCurrent() && origin === this.activeOrigin) {
        // Silent retries hid minutes of Director-503 recovery delays in the 2026-08 incident.
        console.warn('[relay] control recovery attempt failed:', errorMessage(error))
        this.recovery.failed(error, this.authorization.noteFailure(error))
        if (error instanceof RelayHostProofTeamChangedError && this.options.onTeamChanged) {
          this.options.onTeamChanged()
          return
        }
        const retryAfterMs = error instanceof RelayHttpError ? (error.retryAfterMs ?? 0) : 0
        this.pacing.scheduleRetry(
          retryAfterMs,
          () => this.handleDrain(origin, message, null),
          answeredCellUrl
        )
      }
    }
  }

  // Migration targets come from the configured director; the front-door fallback only ever
  // confirms the origin it was asked at (requestRelayAssignment pins it).
  private askDirector(
    relayToken: string,
    ask: Pick<Parameters<typeof requestRelayAssignment>[0], 'preferredRegion' | 'regionCorrection'>
  ): Promise<RelayAssignment> {
    return requestRelayAssignment({
      directorUrl: this.options.directorUrl,
      relayToken,
      relayHostId: this.options.relayHostId,
      reconnect: true,
      ...ask,
      // Where the director's hostname is unreachable, the front door this host was last handed.
      fallbackOrigin: this.assignment?.authOrigin ?? this.assignment?.cellUrl,
      isCurrent: () => this.isCurrent(),
      fetch: this.options.fetch
    })
  }

  private async replaceRefusedAssignment(origin: RelayControlOrigin): Promise<boolean> {
    if (!this.newerDeferredAssignment()) {
      await this.askForRefusedEpoch()
    }
    const next = this.newerDeferredAssignment()
    // A recovery that started during the ask uses the deferred answer itself, or already replaced
    // this origin.
    const recovered = Boolean(
      this.rotationPromise || this.pacing.retry.pending || origin !== this.activeOrigin
    )
    const { relayJwt } = this
    if (!next || !relayJwt || recovered) {
      return false
    }
    // Holds off recovery: the relay closes the old control before the new one's ack arrives.
    this.rotationPromise = this.seatReplacement(origin, next, relayJwt).finally(() => {
      this.rotationPromise = null
      this.recovery.attemptEnded()
      if (origin === this.activeOrigin && !origin.hasLiveControl()) {
        // It closed while no recovery could start.
        this.handleDrain(origin, resolveDirector(0), { kind: 'close', code: 1006 })
      }
    })
    await this.rotationPromise
    return true
  }

  private newerDeferredAssignment(): RelayAssignment | null {
    const deferred = this.deferredAssignment
    return deferred && deferred.assignmentEpoch > (this.assignment?.assignmentEpoch ?? 0)
      ? deferred
      : null
  }

  // A newer answer is parked, so a failed connect retries it without another ask.
  private async askForRefusedEpoch(): Promise<void> {
    if (!this.relayJwt || !this.pacing.allowRefusedEpochAsk()) {
      return
    }
    // regionCorrection marks the ask of a connected host: the director answers the placement it
    // has stored instead of choosing a new URL and raising the epoch again.
    const ask = this.askDirector(this.relayJwt, {
      regionCorrection: { v: 1, action: 'issue-window' }
    }).then(
      (answer) => {
        this.pacing.refusedEpochAskAnswered()
        this.applyAssignmentMetadata(answer)
      },
      (error) => {
        console.warn('[relay] ask after a refused epoch failed:', errorMessage(error))
        this.pacing.refusedEpochAskFailed(
          error instanceof RelayHttpError ? (error.retryAfterMs ?? 0) : 0
        )
      }
    )
    const waited = new Promise<void>((resolve) => {
      setTimeout(resolve, REFUSED_EPOCH_ASK_WAIT_MS).unref?.()
    })
    await Promise.race([ask, waited])
  }

  private async seatReplacement(
    origin: RelayControlOrigin,
    next: RelayAssignment,
    relayJwt: string
  ): Promise<void> {
    try {
      if (next.cellUrl === origin.cellUrl) {
        // Never falls back to a fresh generation: that would drop phones the old control serves.
        await origin.rebind(relayJwt, next)
        this.assertCurrent()
        this.assignment = next
        this.drainingOrigins.delete(origin)
      } else {
        await this.activateTarget(origin, next, relayJwt, LIVE_CONTROL_DRAIN_GRACE_MS)
        this.pacing.connected()
      }
    } catch (error) {
      if (isRefusedAssignment(error) && this.deferredAssignment === next) {
        this.deferredAssignment = null
      }
      throw error
    }
    if (this.deferredAssignment === next) {
      this.deferredAssignment = null
    }
    this.options.onStatus('registered')
    this.recovery.succeeded()
  }

  private async activateTarget(
    origin: RelayControlOrigin,
    assignment: RelayAssignment,
    relayJwt: string,
    graceMs: number
  ): Promise<void> {
    const target = this.createOrigin(assignment, relayJwt)
    this.origins.add(target)
    try {
      await target.open({ degraded: this.pacing.degraded })
      this.assertCurrent()
    } catch (error) {
      this.origins.delete(target)
      target.closeNow()
      throw error
    }
    this.activeOrigin = target
    this.assignment = assignment
    this.retirement.schedule(origin, graceMs)
    this.retirement.maybeClose(origin)
  }

  private assertCurrent(): void {
    if (!this.isCurrent()) {
      throw new Error('stale_relay_origin_pool')
    }
  }

  private isCurrent(): boolean {
    return !this.closed && this.options.isCurrent()
  }
}
