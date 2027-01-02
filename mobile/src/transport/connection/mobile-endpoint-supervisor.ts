import type { MobileEndpointSupervisorDependencies } from './mobile-endpoint-supervisor-contract'
import type { DirectReturnProbe } from '../relay/mobile-direct-return-probe'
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
import type { MobileRelayEndpoint } from '#shared/remote-runtime/relay/mobile-relay-credential-contract'
import { MobileRelayBackgroundGrace, type RelayHedge } from '../relay/mobile-relay-background-grace'
import type { MobileEndpointCredentialRotator } from './mobile-endpoint-credential-rotator'

// A relay dial predating app resume can survive a suspended socket without a close event; replace it
// after the direct path's 2s stale-dial window instead of waiting out a relay dial stage budget.
const RELAY_STALE_FOREGROUND_DIAL_MS = 2_000

export class MobileEndpointSupervisor {
  private bundle: MobileRelayCredentialBundle | null = null
  private stopped = false
  private operationOwner: SupervisorOperationOwner = 'none'
  private pendingReplace = false
  private pendingHedge: RelayHedge | null = null
  private replaceQueuedBehindRecovery = false
  private recoveryQueuedBehindOperation = false
  private readonly dialAbort = createDialAbortController()
  private readonly nudgeRouter: MobileEndpointNudgeRouter
  private relayRotationPending = false
  private relayDialStartedAt: number | null = null
  private lastDemandAt = Number.NEGATIVE_INFINITY
  private unsubscribeState: (() => void) | null = null
  private readonly hysteresis = new MobileEndpointHysteresis()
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
    this.logRelay = createRelayRecoveryLog(dependencies.now, dependencies.onLog)
    this.relayReconnect = new RelayReconnectController(
      dependencies,
      (retry) =>
        retry && this.operationOwner === 'none' && this.directGrace.retryRace(retry)
          ? this.recoverRelay(true, true)
          : this.recoverRelay(),
      () =>
        this.logRelay('retry paused until a screen opens this host, app resume, or network change'),
      () => this.relayRotationPending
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
      setForeground: this.setForeground.bind(this),
      hedgeNetworkChange: () => this.backgroundGrace.hedgeNetworkChange()
    })
    this.leaseRotation = new RelayLeaseRotationTimer(dependencies, () => {
      this.relayRotationPending = true
      void this.recoverRelay(true)
    })
    this.directGrace = new MobileRelayDirectGraceTimer(dependencies, shared, hostId, () => {
      void this.recoverRelay(true, true)
    })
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
      (hedge) => this.hedgeForegroundResume(hedge)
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
    if (!this.bundle) {
      this.logRelay('credential bundle unavailable at start; recovery will re-read')
    }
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
  nudge = (reason: ForegroundNudgeReason): void => {
    if (reason === 'app-resume') {
      this.abortStaleRelayDialOnResume()
    }
    this.nudgeRouter.nudge(reason)
  }
  setHeld = (held: boolean): void => this.relayReconnect.setHeld(held)

  private clearQueuedWork(): void {
    this.dialAbort.abortAll()
    this.relayDialStartedAt = null
    this.pendingReplace = false
    this.replaceQueuedBehindRecovery = this.recoveryQueuedBehindOperation = false
    this.pendingHedge = null
  }

  setForeground(foreground: boolean, fromBackground = true): void {
    if (foreground) {
      this.abortStaleRelayDialOnResume()
    }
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
      this.hedgeForegroundResume(hedge)
    }
  }

  private abortStaleRelayDialOnResume(): void {
    if (this.stopped || this.operationOwner !== 'relay' || this.relayDialStartedAt === null) {
      return
    }
    if (this.logical.getState() === 'connected') {
      return
    }
    if (this.dependencies.now() - this.relayDialStartedAt < RELAY_STALE_FOREGROUND_DIAL_MS) {
      return
    }
    this.relayDialStartedAt = null
    this.logRelay('restarting stale relay dial after app resume')
    // Reuse the queued-replacement replay so the redial owns its failure retries.
    this.pendingReplace = true
    this.replaceQueuedBehindRecovery = true
    this.dialAbort.abortAll()
  }

  private hedgeForegroundResume(pending: RelayHedge): void {
    if (this.isActive() && this.operationOwner === 'direct-probe') {
      this.pendingHedge = pending
      this.directProbe.abort()
    } else {
      const hedge = trackForegroundHedge(this.logical, pending, this.logRelay)
      void this.recoverRelay(true, false, hedge.superseded, pending.endsWithSession).finally(
        hedge.finish
      )
    }
  }

  // forceReplacement bypasses live-direct guards; ownsRecovery books cooldown and retires stale sessions on failure.
  private async recoverRelay(
    forceReplacement = false,
    ownsRecovery = false,
    extraAbort?: () => boolean,
    endsWithSession = false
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
    if (!forceReplacement && !this.relayReconnect.needsRecovery(this.logical.getState())) {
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
    this.relayDialStartedAt = this.dependencies.now()
    this.replaceQueuedBehindRecovery = this.recoveryQueuedBehindOperation = false
    const startEpoch = this.dialAbort.epoch()
    const isCancelled = () => this.dialAbort.epoch() !== startEpoch
    let retryAfterOperation = false
    let withdrewWithoutDial = false
    try {
      const outcome = await executeRelayRecoveryDial({
        getBundle: () => this.bundle,
        forceReplacement,
        ownsRecovery,
        endsWithSession,
        isCancelled,
        extraAbort: extraAbort ? () => isCancelled() || extraAbort() : isCancelled,
        logical: this.logical,
        relayReconnect: this.relayReconnect,
        sessionEstablisher: this.sessionEstablisher,
        readBundle: () => this.dependencies.readBundle(this.hostId),
        adoptBundle: (bundle) => (this.bundle = bundle),
        isActive: this.isActive,
        logRelay: this.logRelay
      })
      if (outcome.clearPendingReplace || outcome.setPendingReplace) {
        this.pendingReplace = outcome.setPendingReplace
      }
      ;({ retryAfterOperation, withdrewWithoutDial } = outcome)
    } finally {
      this.operationOwner = 'none'
      this.relayDialStartedAt = null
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
