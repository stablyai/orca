import { StaleRelayBrokerError } from './relay-session-broker-contract'
import type { RelaySessionBrokerOptions } from './relay-session-broker-contract'
import {
  relayStatusCellUrl,
  type MobileRelayStatus as RelayBrokerStatus
} from '#shared/remote-runtime/relay/mobile-relay-status'
import {
  isPairingInviteFresh,
  type PairingRelay
} from '#shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import type * as RelayCredentials from '#shared/remote-runtime/relay/mobile-relay-credential-contract'
import {
  RELAY_HOST_CLOSE_REASON,
  type RelayHostCloseReason
} from '#shared/remote-runtime/relay/relay-host-close-reason'
import type { DeviceCredentialInstallAuthorization } from '../control-channel/relay-control-requests'
import {
  deriveRelayHostId,
  requestRelayAssignment,
  type RelayAuthorization,
  type RelayAssignment
} from '../director/relay-http-client'
import { cloudSessionFetch } from '../../../network/main-session-fetch'
import { RelayServerClock } from '../director/relay-server-clock'
import { RelayUnavailableError } from '../authentication/relay-readiness'
import { relayIdentityKey } from '../authentication/relay-auth-identity'
import type { RelayControlRecovery } from '../authentication/relay-coordinated-broker'
import { RelayOriginPool } from '../origin-lifecycle/relay-origin-pool'
import { RelayRegionRefresh } from '../region-selection/relay-region-refresh'
import { relayRenewalDelayMs } from './relay-renewal-jitter'
import * as renewalOrigin from './relay-renewal-origin'
import { RelayWallClockTimer } from './relay-wall-clock-timer'
import { singleFlight } from './relay-single-flight'

// Mirror the relay's invite issue: the 10 min limit less its 30 s skew margin.
const RELAY_INVITE_LIFETIME_MS = 570_000

export class RelaySessionBroker {
  private readonly options: RelaySessionBrokerOptions
  private readonly serverClock: RelayServerClock
  private readonly relayHostId: string
  private readonly originPool: RelayOriginPool
  private readonly regionRefresh: RelayRegionRefresh | null
  private authorization: RelayAuthorization | null = null
  private readonly refreshTimer: RelayWallClockTimer
  private readonly renewalOrigin = new renewalOrigin.RelayRenewalOrigin()
  // A 4401 recovery forcing a refresh shares the renewal timer's exchange.
  private readonly refreshAuthorization = singleFlight(() => this.renewAuthorization())
  private closed = false

  private constructor(options: RelaySessionBrokerOptions) {
    // A renewal timed on the wrong clock is due at the wrong time: set it again.
    this.serverClock = new RelayServerClock(options.now, () => this.scheduleRefresh())
    this.options = {
      ...options,
      now: () => this.serverClock.now(),
      fetch: this.serverClock.observing(options.fetch ?? cloudSessionFetch)
    }
    this.refreshTimer = new RelayWallClockTimer(options.now)
    this.relayHostId = deriveRelayHostId(options.keypair.publicKey)
    this.originPool = new RelayOriginPool({
      directorUrl: options.authConfig.relayDirectorUrl,
      relayHostId: this.relayHostId,
      identity: options.identity,
      keypair: options.keypair,
      appVersion: options.appVersion,
      mobileSocketWiring: options.mobileSocketWiring,
      isCurrent: () => this.isCurrent(),
      onStatus: (status) => this.publishStatus(status),
      resolvePreferredRegion: options.resolvePreferredRegion,
      renewAuthorization: () => this.refreshAuthorization(),
      onTeamChanged: () => this.closeForReconnect(),
      fetch: this.options.fetch,
      createControlSocket: options.createControlSocket,
      createDataSocket: options.createDataSocket,
      random: options.random,
      serverClock: this.serverClock,
      now: this.options.now
    })
    this.regionRefresh = options.measureRegionDecision
      ? new RelayRegionRefresh({
          directorUrl: options.authConfig.relayDirectorUrl,
          relayHostId: this.relayHostId,
          token: () => this.authorization?.relayToken,
          assignment: () => this.originPool.activeAssignment,
          isCurrent: () => this.isCurrent(),
          isOnline: () => this.originPool.hasLiveControl(),
          applyAssignment: (assignment) => this.originPool.applyAssignmentMetadata(assignment),
          measure: options.measureRegionDecision,
          fetch: options.fetch,
          now: options.now,
          random: options.random
        })
      : null
  }

  static async connect(options: RelaySessionBrokerOptions): Promise<RelaySessionBroker> {
    const broker = new RelaySessionBroker(options)
    try {
      await broker.open(options.accessToken)
      return broker
    } catch (error) {
      broker.closeNow()
      throw error
    }
  }

  get hostId(): string {
    return this.relayHostId
  }

  get currentAssignment(): RelayAssignment | null {
    return this.originPool.activeAssignment
  }

  get ownerIdentityKey(): string {
    return relayIdentityKey(this.options.identity)
  }

  isLive(): boolean {
    return !this.closed && this.originPool.hasLiveControl()
  }

  // An expiring relay JWT needs no check here: refresh give-up closes the broker and reports it.
  isRecovering(): boolean {
    return !this.closed && this.originPool.isRecovering()
  }

  get controlRecovery(): RelayControlRecovery | null {
    return this.closed ? null : this.originPool
  }

  get endpoint(): RelayCredentials.MobileRelayEndpoint | null {
    const assignment = this.originPool.activeAssignment
    if (!assignment) {
      return null
    }
    return {
      v: 1,
      directorUrl: this.options.authConfig.relayDirectorUrl,
      cellUrl: assignment.cellUrl,
      assignmentEpoch: assignment.assignmentEpoch,
      relayHostId: this.relayHostId,
      e2eeFraming: 2
    }
  }

  /** `now`: the clock that accepted the invite's expiry, for whoever checks it again. */
  async createPairingRelay(
    relayDeviceId: string
  ): Promise<{ relay: PairingRelay; now: () => number }> {
    const assignment = this.originPool.activeAssignment
    const control = this.originPool.activeControl
    if (!assignment || !control) {
      throw new Error(`relay_${this.originPool.controlFailure ?? 'control_not_active'}`)
    }
    const invite = await control.createInvite(relayDeviceId)
    this.assertCurrent()
    return {
      relay: {
        v: 1,
        directorUrl: this.options.authConfig.relayDirectorUrl,
        cellUrl: assignment.cellUrl,
        assignmentEpoch: assignment.assignmentEpoch,
        relayHostId: this.relayHostId,
        inviteToken: invite.inviteToken,
        inviteExpiresAt: invite.expiresAt,
        e2eeFraming: 2
      },
      now: this.clockAcceptingInvite(invite.expiresAt)
    }
  }

  private clockAcceptingInvite(expiresAt: number): () => number {
    const { localNow } = this.serverClock
    const isFresh = (now: number): boolean => isPairingInviteFresh(expiresAt, now)
    if (isFresh(localNow())) {
      return localNow
    }
    if (this.serverClock.confirms(isFresh)) {
      return () => this.serverClock.now()
    }
    throw new RelayUnavailableError({
      reason: 'clock_skew',
      retryAt: null,
      clockOffsetMs: localNow() - (expiresAt - RELAY_INVITE_LIFETIME_MS)
    })
  }

  revokeDevice(relayDeviceId: string, reqId?: string): Promise<void> {
    const control = this.originPool.activeControl
    if (!control) {
      return Promise.reject(new Error('relay_control_not_active'))
    }
    return control.revokeDevice(relayDeviceId, reqId)
  }

  async installCredential(
    relayDeviceId: string,
    params: RelayCredentials.PairingProvisionRelayParams,
    authorization: DeviceCredentialInstallAuthorization
  ): Promise<RelayCredentials.DeviceCredentialInstalled> {
    const control =
      authorization.mode === 'relay-basis'
        ? this.originPool.controlForBasis(authorization.basisConnId)
        : this.originPool.activeControl
    if (!control) {
      throw new Error('relay_control_not_active')
    }
    const message = await control.installCredential({
      relayDeviceId,
      authorization,
      ...params
    })
    this.assertCurrent()
    const { type: _type, ...result } = message
    return result
  }

  async credentialInstallStatus(
    relayDeviceId: string,
    reqId: string
  ): Promise<RelayCredentials.DeviceCredentialInstallStatusResult> {
    const control = this.originPool.activeControl
    if (!control) {
      throw new Error('relay_control_not_active')
    }
    const message = await control.credentialInstallStatus(relayDeviceId, reqId)
    this.assertCurrent()
    const { type: _type, ...result } = message
    return result
  }

  async confirmResume(
    basisConnId: string,
    reqId: string
  ): Promise<RelayCredentials.DeviceResumeConfirmed> {
    const control = this.originPool.controlForBasis(basisConnId)
    if (!control) {
      throw new Error('relay_basis_origin_not_found')
    }
    const message = await control.confirmResume(basisConnId, reqId)
    this.assertCurrent()
    const { type: _type, ...result } = message
    return result
  }

  closeNow(hostCloseReason?: RelayHostCloseReason): void {
    if (this.closed) {
      return
    }
    const publishOffline = this.options.isCurrent()
    this.closed = true
    this.refreshTimer.cancel()
    this.originPool.closeNow(hostCloseReason)
    this.regionRefresh?.close()
    if (publishOffline) {
      const reason =
        hostCloseReason === RELAY_HOST_CLOSE_REASON.SIGNED_OUT ? 'signed_out' : undefined
      this.options.onStatus('offline', undefined, undefined, reason)
    }
  }

  private async open(accessToken: string): Promise<void> {
    this.publishStatus('connecting')
    const [authorization, preferredRegion] = await Promise.all([
      renewalOrigin.exchangeWithAccessTokenRetry(
        {
          endpoint: this.options.authConfig.relayTokenEndpoint,
          accessToken,
          keypair: this.options.keypair,
          fetch: this.options.fetch
        },
        this.options.refreshAccessToken
      ),
      this.options.resolvePreferredRegion?.().catch(() => undefined) ?? Promise.resolve(undefined)
    ])
    this.assertCurrent()
    const assignment = await requestRelayAssignment({
      directorUrl: this.options.authConfig.relayDirectorUrl,
      relayToken: authorization.relayToken,
      relayHostId: this.relayHostId,
      // Director verifies durable-assignment claims; first-ever pairing falls through to placement.
      reconnect: true,
      preferredRegion,
      ...(this.regionRefresh
        ? { regionCorrection: { v: 1 as const, action: 'issue-window' as const } }
        : {}),
      isCurrent: () => this.isCurrent(),
      fetch: this.options.fetch
    })
    this.assertCurrent()
    try {
      await this.originPool.openInitial(assignment, authorization.relayToken)
    } catch (error) {
      if (!this.isCurrent()) {
        throw new StaleRelayBrokerError()
      }
      throw error
    }
    this.assertCurrent()
    this.authorization = authorization
    this.publishStatus('registered')
    this.scheduleRefresh()
    this.regionRefresh?.start(assignment)
  }

  private scheduleRefresh(): void {
    const auth = this.authorization
    if (!auth || this.closed) {
      return
    }
    const now = (this.options.now ?? Date.now)()
    const delay = relayRenewalDelayMs(auth.expiresAt, now, this.options.random ?? Math.random)
    this.refreshTimer.schedule(delay, () => void this.refreshAuthorization())
  }

  /** True once the new token reached the origin pool. */
  private async renewAuthorization(): Promise<boolean> {
    // After an unanswered relay-token exchange, retries alternate with the director's authOrigin.
    const authOrigin = this.originPool.activeAssignment?.authOrigin
    const retry = () => void this.refreshAuthorization()
    try {
      const via = this.renewalOrigin.next(authOrigin)
      const result = await renewalOrigin.renewRelayAuthorization(
        this.options,
        via,
        // A computer already offline does not wait its turn.
        this.originPool.hasLiveControl() ? this.authorization?.expiresAt : undefined
      )
      this.assertCurrent()
      if (result.kind === 'renewed') {
        this.renewalOrigin.succeeded()
        this.originPool.refreshAuthorization(result.authorization.relayToken)
        this.authorization = result.authorization
        this.regionRefresh?.checkDeadline()
        this.scheduleRefresh()
        return true
      }
      if (result.kind === 'deferred') {
        this.refreshTimer.schedule(0, retry)
      } else if (result.hostCloseReason || !this.isCurrent()) {
        this.closeNow(result.hostCloseReason)
      } else {
        // The team may only have changed: connect again with what the account says now.
        this.closeForReconnect()
      }
    } catch (error) {
      this.renewalOrigin.failed(error, authOrigin)
      const exp = this.authorization?.expiresAt ?? 0
      const delay = this.isCurrent()
        ? renewalOrigin.relayRenewalRetryDelayMs(exp, this.options, error)
        : null
      if (delay !== null) {
        this.refreshTimer.schedule(delay, retry)
      } else {
        this.closeForReconnect()
      }
    }
    return false
  }

  private closeForReconnect(): void {
    this.closeNow()
    this.options.onSelfClose?.()
  }

  private assertCurrent(): void {
    if (!this.isCurrent()) {
      throw new StaleRelayBrokerError()
    }
  }

  private isCurrent(): boolean {
    return !this.closed && this.options.isCurrent()
  }

  private publishStatus(status: RelayBrokerStatus): void {
    if (!this.isCurrent()) {
      return
    }
    const cellUrl = this.originPool.activeAssignment?.cellUrl
    const reason = status === 'offline' ? this.originPool.controlFailure : null
    this.options.onStatus(
      status,
      relayStatusCellUrl(status, cellUrl),
      undefined,
      reason ?? undefined
    )
    if (status === 'registered' && cellUrl) {
      // Cell probes must never delay the live session.
      this.options.onAssignedCellActive?.(cellUrl)
    }
  }
}
