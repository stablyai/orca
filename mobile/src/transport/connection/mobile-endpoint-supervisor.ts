import type { MobileEndpointSupervisorDependencies } from './mobile-endpoint-supervisor-contract'
import type { DirectReturnProbe } from '../relay/mobile-direct-return-probe'
import * as relayDiagnosticLog from '../../diagnostics/connection/mobile-relay-diagnostic-log'
import {
  bindSupervisorLogicalState,
  createDialAbortController,
  createSupervisorDirectReturnProbe,
  createSupervisorNudgeRouter,
  trackForegroundHedge,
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
  private operationOwner: SupervisorOperationOwner = 'none'
  private pendingReplace = false
  private pendingHedge: { inboundBefore: number; resumeGeneration: number } | null = null
  private replaceQueuedBehindRecovery = false
  private recoveryQueuedBehindOperation = false
  private readonly dialAbort = createDialAbortController()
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
    this.hysteresis = new MobileEndpointHysteresis()
    this.logRelay = createRelayRecoveryLog(dependencies.now, dependencies.onLog)
    this.relayReconnect = new RelayReconnectController(
      dependencies,
      this.recoverRelay.bind(this),
      () =>
        this.logRelay('retry paused until a screen opens this host, app resume, or network change')
    )
    this.relayReconnect.reportRecoveryTo(logical)
    const shared = {
      logical,
      dependencies,
      controller: this.relayReconnect,
      isStopped: () => this.stopped,
      isActive: () => this.isActive(),
      isForeground: () => this.backgroundGrace.isForeground(),
      directProbe: () => this.directProbe,
      directGrace: () => this.directGrace,
      hysteresis: this.hysteresis,
      bundle: () => this.bundle,
      adoptBundle: (bundle: MobileRelayCredentialBundle) => (this.bundle = bundle),
      logRelay: this.logRelay
    }
    this.nudgeRouter = createSupervisorNudgeRouter({
      ...shared,
      setForeground: this.setForeground.bind(this)
    })
    this.leaseRotation = new RelayLeaseRotationTimer(dependencies, () => {
      this.relayRotationPending = true
      void this.recoverRelay(true)
    })
    this.directGrace = new MobileRelayDirectGraceTimer(
      dependencies,
      shared,
      hostId,
      () => void this.recoverRelay(true, true)
    )
    this.sessionEstablisher = createSupervisorSessionEstablisher({
      ...shared,
      hostId,
      relay,
      leaseRotation: this.leaseRotation,
      clearRotationPending: () => (this.relayRotationPending = false),
      subscribeAbort: this.dialAbort.subscribe
    })
    this.credentialRotator = createSupervisorCredentialRotator({
      ...shared,
      sessionEstablisher: this.sessionEstablisher,
      recoverRelay: () => this.recoverRelay()
    })
    this.directProbe = createSupervisorDirectReturnProbe({
      ...shared,
      hysteresis: this.hysteresis,
      isOperationInFlight: () => this.operationOwner !== 'none',
      onBeginOperation: () => (this.operationOwner = 'direct-probe'),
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
      (inbound, gen) => void this.hedgeForegroundResume(inbound, gen)
    )
  }

  async start(): Promise<void> {
    // Overlap keychain bundle read with path-memory load so off-LAN cold starts do not wait serially.
    const connectedGeneration =
      this.logical.getState() === 'connected' ? this.logical.getGeneration() : null
    void this.directGrace.loadLastGoodPath()
    this.bundle = await this.dependencies.readBundle(this.hostId).catch(() => null)
    if (this.stopped) {
      return
    }
    // Recovery re-reads durable credentials each attempt, so an opening keychain race cannot disable relay for the process lifetime.
    relayDiagnosticLog.logRelaySupervisorStarted(this.logRelay, this.logical, this.bundle)
    this.unsubscribeState = bindSupervisorLogicalState(
      {
        logical: this.logical,
        backgroundGrace: this.backgroundGrace,
        directGrace: this.directGrace,
        directProbe: this.directProbe,
        relayReconnect: this.relayReconnect,
        credentialRotator: this.credentialRotator,
        getBundle: () => this.bundle,
        clearPendingReplace: () => (this.pendingReplace = false),
        logRelay: this.logRelay
      },
      connectedGeneration
    )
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

  private clearQueuedWork(): void {
    this.dialAbort.abortAll()
    this.replaceQueuedBehindRecovery = this.recoveryQueuedBehindOperation = false
    this.pendingHedge = null
  }

  setForeground(foreground: boolean, fromBackground = true): void {
    if (!foreground) {
      this.clearQueuedWork()
    }
    this.backgroundGrace.setForeground(foreground, fromBackground)
    if (foreground && this.relayRotationPending) {
      void this.recoverRelay(true)
    }
  }

  demand = (): void => {
    const now = this.dependencies.now()
    const eligible = this.isActive() && now - this.lastDemandAt >= 5_000
    if (eligible && this.relayReconnect.handleDemand(this.logical)) {
      this.lastDemandAt = now
    }
  }

  stop(): void {
    this.stopped = true
    this.clearQueuedWork()
    this.directProbe.stop()
    this.unsubscribeState?.()
    this.unsubscribeState = null
    this.backgroundGrace.stop()
  }

  private finishDirectProbeOperation(): void {
    this.operationOwner = 'none'
    const hedge = this.pendingHedge
    this.pendingHedge = null
    if (
      this.pendingReplace ||
      this.relayRotationPending ||
      this.logical.getState() !== 'connected'
    ) {
      void this.recoverRelay(this.relayRotationPending)
    } else if (hedge) {
      void this.hedgeForegroundResume(hedge.inboundBefore, hedge.resumeGeneration)
    }
  }

  private hedgeForegroundResume(inboundBefore: number, resumeGeneration: number): Promise<void> {
    if (!this.isActive()) {
      return Promise.resolve()
    }
    if (this.operationOwner === 'direct-probe') {
      this.pendingHedge = { inboundBefore, resumeGeneration }
      this.directProbe.abort()
      return Promise.resolve()
    }
    const hedge = trackForegroundHedge(this.logical, inboundBefore, resumeGeneration, this.logRelay)
    return this.recoverRelay(true, false, hedge.superseded).finally(hedge.finish)
  }

  // forceReplacement bypasses live-direct guards; ownsRecovery books cooldown and retires stale sessions on failure.
  private async recoverRelay(
    forceReplacement = false,
    ownsRecovery = false,
    extraAbort?: () => boolean
  ): Promise<void> {
    if (!this.isActive()) {
      return
    }
    if (this.operationOwner !== 'none') {
      this.pendingReplace ||= forceReplacement && ownsRecovery
      if (this.operationOwner !== 'direct-probe') {
        this.replaceQueuedBehindRecovery ||= forceReplacement && ownsRecovery
        this.recoveryQueuedBehindOperation ||= !forceReplacement
      } else if (forceReplacement || this.relayReconnect.needsRecovery(this.logical.getState())) {
        this.directProbe.abort()
      }
      return
    }
    forceReplacement ||= this.pendingReplace
    ownsRecovery ||= this.pendingReplace
    this.pendingReplace = false
    if (!forceReplacement && !this.directGrace.recoveryDue(this.relayReconnect)) {
      return
    }
    if (!forceReplacement && this.directGrace.holdsRelayForDirect()) {
      return
    }
    const deferral = this.relayReconnect.deferral()
    if (deferral) {
      this.pendingReplace ||= ownsRecovery
      this.logDeferral(deferral)
      this.leaseRotation.rearmAfterCooldown(deferral, this.relayRotationPending)
      return
    }
    this.operationOwner = 'relay'
    this.replaceQueuedBehindRecovery = this.recoveryQueuedBehindOperation = false
    const startEpoch = this.dialAbort.epoch()
    let retryAfterOperation = false
    let withdrewWithoutDial = false
    try {
      const outcome = await executeRelayRecoveryDial({
        getBundle: () => this.bundle,
        forceReplacement,
        ownsRecovery,
        extraAbort: () => this.dialAbort.epoch() !== startEpoch || Boolean(extraAbort?.()),
        logical: this.logical,
        relayReconnect: this.relayReconnect,
        sessionEstablisher: this.sessionEstablisher,
        readBundle: () => this.dependencies.readBundle(this.hostId),
        adoptBundle: (bundle) => (this.bundle = bundle),
        isActive: this.isActive,
        recoveryDue: () => this.directGrace.recoveryDue(this.relayReconnect),
        logRelay: this.logRelay
      })
      if (outcome.clearPendingReplace || outcome.setPendingReplace) {
        this.pendingReplace = outcome.setPendingReplace
      }
      ;({ retryAfterOperation, withdrewWithoutDial } = outcome)
    } finally {
      this.operationOwner = 'none'
      if (forceReplacement && this.relayRotationPending && this.isActive()) {
        this.leaseRotation.armRetry(this.relayReconnect.retryDelayMs(5000))
      }
      const replay =
        (withdrewWithoutDial && this.replaceQueuedBehindRecovery && this.pendingReplace) ||
        (this.recoveryQueuedBehindOperation &&
          (withdrewWithoutDial || (forceReplacement && !ownsRecovery)) &&
          this.relayReconnect.needsRecovery(this.logical.getState()))
      this.replaceQueuedBehindRecovery = this.recoveryQueuedBehindOperation = false
      if ((retryAfterOperation || replay) && this.isActive()) {
        this.recoverRelay().catch((error: unknown) =>
          this.logRelay('relay recovery replay failed', String(error).slice(0, 80))
        )
      }
    }
  }
}
