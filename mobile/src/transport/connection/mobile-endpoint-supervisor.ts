import type { MobileEndpointSupervisorDependencies } from './mobile-endpoint-supervisor-contract'
import type { DirectReturnProbe } from '../relay/mobile-direct-return-probe'
import {
  bindSupervisorLogicalState,
  createSupervisorDirectReturnProbe,
  createSupervisorNudgeRouter,
  isForegroundHedgeSuperseded,
  type SupervisorOperationOwner
} from './mobile-endpoint-direct-probe-wiring'
import { RelayReconnectController } from '../relay/mobile-relay-reconnect-controller'
import { RelayLeaseRotationTimer } from '../relay/mobile-relay-lease-rotation-timer'
import { MobileEndpointHysteresis } from './mobile-endpoint-hysteresis'
import {
  createSupervisorCredentialRotator,
  createSupervisorSessionEstablisher,
  executeRelayRecoveryDial
} from './mobile-endpoint-recovery-dial'
import {
  createRelayRecoveryLog,
  type RelayRecoveryLog
} from '../../diagnostics/connection/mobile-relay-recovery-log'
import { createRelayDeferralLog } from '../../diagnostics/connection/mobile-relay-deferral-log'
import type { MobileRelayCredentialBundle } from '../../host-credentials/mobile-relay-credential-bundle'
import type { MobileEndpointNudgeRouter } from './mobile-endpoint-nudge-router'
import { MobileRelayDirectGraceTimer } from '../relay/mobile-relay-direct-grace-timer'
import type { MobileRelaySessionEstablisher } from '../relay/mobile-relay-session-establisher'
import type { StableLogicalRpcClient } from './stable-logical-rpc-client'
import type { ForegroundNudgeReason } from './connection-state'
import type { MobileRelayEndpoint } from '../../../../src/shared/remote-runtime/relay/mobile-relay-credential-contract'
import { MobileRelayBackgroundGrace } from '../relay/mobile-relay-background-grace'
import type { MobileEndpointCredentialRotator } from './mobile-endpoint-credential-rotator'

export class MobileEndpointSupervisor {
  private bundle: MobileRelayCredentialBundle | null = null
  private stopped = false
  private operationInFlight = false
  private operationOwner: SupervisorOperationOwner = 'none'
  private pendingReplace = false
  private pendingHedge: { inboundBefore: number; resumeGeneration: number } | null = null
  // A forced race queued behind a relay operation; that operation's finally replays it.
  private replaceQueuedBehindRecovery = false
  private readonly nudgeRouter: MobileEndpointNudgeRouter
  private relayRotationPending = false
  private lastDemandAt = Number.NEGATIVE_INFINITY
  private unsubscribeState: (() => void) | null = null
  private readonly hysteresis: MobileEndpointHysteresis
  private readonly relayReconnect: RelayReconnectController
  private readonly leaseRotation: RelayLeaseRotationTimer
  private readonly logRelay: RelayRecoveryLog
  // Lazy: logRelay is assigned in the constructor.
  private readonly logDeferral = createRelayDeferralLog((m, d) => this.logRelay(m, d))
  private readonly directProbe: DirectReturnProbe
  private readonly directGrace: MobileRelayDirectGraceTimer
  private readonly backgroundGrace: MobileRelayBackgroundGrace
  private readonly sessionEstablisher: MobileRelaySessionEstablisher
  private readonly credentialRotator: MobileEndpointCredentialRotator

  constructor(
    private readonly logical: StableLogicalRpcClient,
    private readonly hostId: string,
    relay: MobileRelayEndpoint,
    private readonly dependencies: MobileEndpointSupervisorDependencies
  ) {
    this.hysteresis = new MobileEndpointHysteresis(dependencies.now())
    this.logRelay = createRelayRecoveryLog(dependencies.now, dependencies.onLog)
    this.relayReconnect = new RelayReconnectController(
      dependencies,
      this.recoverRelay.bind(this),
      () =>
        this.logRelay('retry paused until a screen opens this host, app resume, or network change')
    )
    this.relayReconnect.reportRecoveryTo(logical)
    this.nudgeRouter = createSupervisorNudgeRouter({
      logical,
      controller: this.relayReconnect,
      isStopped: () => this.stopped,
      isForeground: () => this.backgroundGrace.isForeground(),
      setForeground: (foreground) => this.setForeground(foreground),
      directProbe: () => this.directProbe,
      directGrace: () => this.directGrace,
      readLocalNetwork: dependencies.readLocalNetwork
    })
    this.leaseRotation = new RelayLeaseRotationTimer(dependencies, () => {
      this.relayRotationPending = true
      void this.recoverRelay(true)
    })
    this.directGrace = new MobileRelayDirectGraceTimer(
      dependencies,
      logical,
      hostId,
      () => void this.recoverRelay(true, true)
    )
    this.sessionEstablisher = createSupervisorSessionEstablisher({
      logical,
      controller: this.relayReconnect,
      dependencies,
      hostId,
      relay,
      hysteresis: this.hysteresis,
      leaseRotation: this.leaseRotation,
      directProbe: () => this.directProbe,
      isActive: () => this.isActive(),
      isForeground: () => this.backgroundGrace.isForeground(),
      isStopped: () => this.stopped,
      bundle: () => this.bundle,
      adoptBundle: (bundle) => (this.bundle = bundle),
      clearRotationPending: () => (this.relayRotationPending = false),
      logRelay: this.logRelay
    })
    this.credentialRotator = createSupervisorCredentialRotator({
      logical,
      dependencies,
      controller: this.relayReconnect,
      sessionEstablisher: this.sessionEstablisher,
      isStopped: () => this.stopped,
      isActive: () => this.isActive(),
      bundle: () => this.bundle,
      adoptBundle: (bundle) => (this.bundle = bundle),
      recoverRelay: () => this.recoverRelay()
    })
    this.directProbe = createSupervisorDirectReturnProbe({
      dependencies,
      hysteresis: this.hysteresis,
      logical,
      isActive: () => this.isActive(),
      isOperationInFlight: () => this.operationInFlight,
      onBeginOperation: () => {
        this.operationInFlight = true
        this.operationOwner = 'direct-probe'
      },
      onDirectMigrated: async () => {
        this.leaseRotation.clear()
        this.relayRotationPending = false
        await this.credentialRotator.rotateIfNeeded(this.relayReconnect.resetForDirectConnection())
      },
      onEndOperation: () => this.finishDirectProbeOperation()
    })
    this.backgroundGrace = new MobileRelayBackgroundGrace(
      dependencies,
      logical,
      this.relayReconnect,
      this.leaseRotation,
      this.directProbe,
      this.directGrace,
      () => this.nudgeRouter.onForegroundReturn(),
      (inboundBefore, resumeGeneration) =>
        void this.hedgeForegroundResume(inboundBefore, resumeGeneration)
    )
  }

  async start(): Promise<void> {
    // Overlap keychain bundle read with path-memory load so off-LAN cold starts do not wait serially.
    const pathLoad = this.directGrace.loadLastGoodPath()
    this.bundle = await this.dependencies.readBundle(this.hostId).catch(() => null)
    if (this.stopped) {
      return
    }
    if (!this.bundle) {
      this.logRelay('credential bundle unavailable at start; recovery will re-read')
    }
    this.unsubscribeState = bindSupervisorLogicalState({
      logical: this.logical,
      backgroundGrace: this.backgroundGrace,
      directGrace: this.directGrace,
      directProbe: this.directProbe,
      relayReconnect: this.relayReconnect,
      credentialRotator: this.credentialRotator,
      getBundle: () => this.bundle,
      clearPendingReplace: () => (this.pendingReplace = false),
      logRelay: this.logRelay
    })
    void pathLoad
    if (this.relayReconnect.needsRecovery(this.logical.getState())) {
      await this.recoverRelay()
    } else {
      this.directProbe.schedule()
      this.directGrace.arm()
    }
  }

  private isActive = (): boolean => !this.stopped && this.backgroundGrace.isForeground()
  nudge = (reason: ForegroundNudgeReason): void => this.nudgeRouter.nudge(reason)
  setHeld = (held: boolean): void => this.relayReconnect.setHeld(held)

  setForeground(foreground: boolean): void {
    if (!foreground) {
      this.replaceQueuedBehindRecovery = false
      this.pendingHedge = null
    }
    this.backgroundGrace.setForeground(foreground)
    if (foreground && this.relayRotationPending) {
      void this.recoverRelay(true)
    }
  }

  demand = (): void => {
    const now = this.dependencies.now()
    if (!this.isActive() || now - this.lastDemandAt < 5_000) {
      return
    }
    if (this.relayReconnect.handleDemand(this.logical)) {
      this.lastDemandAt = now
    }
  }

  stop(): void {
    this.stopped = true
    this.replaceQueuedBehindRecovery = false
    this.pendingHedge = null
    this.directProbe.stop()
    this.unsubscribeState?.()
    this.unsubscribeState = null
    this.backgroundGrace.stop()
  }

  private finishDirectProbeOperation(): void {
    this.operationInFlight = false
    this.operationOwner = 'none'
    const hedge = this.pendingHedge
    this.pendingHedge = null
    const needRecovery =
      this.pendingReplace || this.relayRotationPending || this.logical.getState() !== 'connected'
    if (needRecovery) {
      void this.recoverRelay(this.relayRotationPending)
    } else if (hedge) {
      void this.hedgeForegroundResume(hedge.inboundBefore, hedge.resumeGeneration)
    }
  }

  private hedgeForegroundResume(inboundBefore: number, resumeGeneration: number): Promise<void> {
    if (!this.isActive()) {
      return Promise.resolve()
    }
    if (this.operationInFlight && this.operationOwner === 'direct-probe') {
      this.pendingHedge = { inboundBefore, resumeGeneration }
      this.directProbe.abort()
      return Promise.resolve()
    }
    const superseded = () =>
      isForegroundHedgeSuperseded(this.logical, inboundBefore, resumeGeneration)
    return this.recoverRelay(true, false, superseded)
  }

  // forceReplacement bypasses live-direct guards; ownsRecovery books cooldown and retires stale sessions on failure.
  // Lease rotation leaves retry ownership to its timer.
  private async recoverRelay(
    forceReplacement = false,
    ownsRecovery = false,
    extraAbort?: () => boolean
  ): Promise<void> {
    if (!this.isActive()) {
      return
    }
    if (this.operationInFlight) {
      this.pendingReplace ||= forceReplacement && ownsRecovery
      if (this.operationOwner !== 'direct-probe') {
        this.replaceQueuedBehindRecovery ||= forceReplacement && ownsRecovery
      } else if (forceReplacement || this.relayReconnect.needsRecovery(this.logical.getState())) {
        this.directProbe.abort()
      }
      return
    }
    forceReplacement ||= this.pendingReplace
    ownsRecovery ||= this.pendingReplace
    this.pendingReplace = false
    // Give connecting/handshaking direct its grace period before unforced relay recovery.
    if (!forceReplacement && !this.relayReconnect.needsRecovery(this.logical.getState())) {
      return
    }
    // Share cooldown across overlapping resume, revival and lease failures to prevent reconnect churn.
    const deferral = this.relayReconnect.deferral()
    if (deferral) {
      // Without a dial, no session was disproven; keep intent queued for forced recovery after cooldown.
      this.pendingReplace ||= ownsRecovery
      this.logDeferral(deferral)
      return
    }
    this.operationInFlight = true
    this.operationOwner = 'relay'
    this.replaceQueuedBehindRecovery = false
    let retryAfterOperation = false
    // Only an operation that withdrew without dialing replays a queued race; a failed dial books its own retry.
    let withdrewWithoutDial = false
    try {
      const outcome = await executeRelayRecoveryDial({
        bundle: this.bundle,
        forceReplacement,
        ownsRecovery,
        extraAbort,
        logical: this.logical,
        relayReconnect: this.relayReconnect,
        sessionEstablisher: this.sessionEstablisher,
        readBundle: () => this.dependencies.readBundle(this.hostId),
        adoptBundle: (bundle) => (this.bundle = bundle),
        isActive: this.isActive,
        logRelay: this.logRelay
      })
      this.bundle = outcome.bundle
      if (outcome.clearPendingReplace || outcome.setPendingReplace) {
        this.pendingReplace = outcome.setPendingReplace
      }
      ;({ retryAfterOperation, withdrewWithoutDial } = outcome)
    } finally {
      this.operationInFlight = false
      this.operationOwner = 'none'
      if (forceReplacement && this.relayRotationPending && this.isActive()) {
        this.leaseRotation.armRetry(this.relayReconnect.retryDelayMs(5000))
      }
      const replay = withdrewWithoutDial && this.replaceQueuedBehindRecovery && this.pendingReplace
      this.replaceQueuedBehindRecovery = false
      if ((retryAfterOperation || replay) && this.isActive()) {
        this.recoverRelay().catch((error: unknown) =>
          this.logRelay('relay recovery replay failed', String(error).slice(0, 80))
        )
      }
    }
  }
}
