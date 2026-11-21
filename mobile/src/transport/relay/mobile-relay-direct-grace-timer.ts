import type { MobileEndpointSupervisorDependencies } from '../connection/mobile-endpoint-supervisor-contract'
import type { StableLogicalRpcClient } from '../connection/stable-logical-rpc-client'
import type { MobileEndpointHysteresis } from '../connection/mobile-endpoint-hysteresis'
import type { DirectReturnProbe } from './mobile-direct-return-probe'
import type { RelayReconnectController } from './mobile-relay-reconnect-controller'

// Give direct (LAN < 50 ms, Tailscale 200-400 ms) a brief head start before racing relay, bounding /24 Wi-Fi collisions.
export const DIRECT_DIAL_GRACE_MS = 450

type DirectGraceTimerDependencies = Pick<
  MobileEndpointSupervisorDependencies,
  | 'setTimer'
  | 'clearTimer'
  | 'lastGoodPathWasDirectHere'
  | 'recordGoodPath'
  | 'directUnavailable'
  | 'now'
>

export class MobileRelayDirectGraceTimer {
  private timer: ReturnType<typeof setTimeout> | null = null
  // Cooldown retries use the last race in this outage even after its timer fires.
  private timerWaitsForDirect = false
  private afterGrace?: () => void
  private armedAt: number | null = null
  // The pending timer holds Relay back for a direct redial or a direct-first resume.
  private holding = false
  // One hold per outage: once it expires, Relay recovery runs at its own pace until something connects.
  private holdSpent = false
  // Unknown while the current network’s path history is being read.
  private directHeadStart: boolean | null = null
  private stopped = false
  // Monotonic counter so a connection, stop, or newer network read wins over an in-flight read.
  private pathReadGeneration = 0
  private pendingPathReadGeneration: number | null = null
  // Serializes path-memory writes so a refresh reads after the newest connection persists.
  private pendingRecord: Promise<void> | null = null
  private headStartSpent = false

  private readonly logical: StableLogicalRpcClient

  constructor(
    private readonly dependencies: DirectGraceTimerDependencies,
    private readonly direct: {
      logical: StableLogicalRpcClient
      // The return probe runs the direct-first attempt; its cooldown says whether one may run now.
      directProbe: () => Pick<DirectReturnProbe, 'probeNow'>
      hysteresis: Pick<MobileEndpointHysteresis, 'canProbe'>
    },
    private readonly hostId: string,
    private readonly dialRelay: () => void
  ) {
    this.logical = direct.logical
  }

  // Off the network of the last good direct connection the head start only delays relay, so race from t=0.
  async loadLastGoodPath(): Promise<void> {
    if (this.stopped) {
      return
    }
    if (this.logical.getState() === 'connected') {
      this.onConnected()
      return
    }
    await this.readLastGoodPath()
  }

  // Re-read path memory on network moves even while a half-open socket still reports connected.
  async refreshLastGoodPath(): Promise<void> {
    await this.readLastGoodPath()
  }

  // Relay recovery is due when the controller needs it, or once direct has had its head start this outage.
  recoveryDue(controller: Pick<RelayReconnectController, 'needsRecovery'>): boolean {
    return controller.needsRecovery(this.logical.getState()) || this.raceUnderway()
  }

  // Past the head start, relay retries run on their own backoff instead of waiting out each direct redial.
  private raceUnderway(): boolean {
    return (
      this.headStartSpent &&
      this.logical.getActivePath() !== 'relay' &&
      this.logical.getState() !== 'connected'
    )
  }

  onConnected(): void {
    if (this.stopped) {
      return
    }
    this.pathReadGeneration += 1
    this.clear()
    const path = this.logical.getActivePath() === 'relay' ? 'relay' : 'direct'
    this.directHeadStart = path === 'direct'
    this.persist(path)
  }

  // A return probe is direct evidence for this network too, so it moves the head start without a cutover.
  recordDirectProbe(reachable: boolean): void {
    if (this.stopped || this.directHeadStart === reachable) {
      return
    }
    this.pathReadGeneration += 1
    this.directHeadStart = reachable
    this.reconcileTimer(reachable)
    this.persist(reachable ? 'direct' : 'relay')
  }

  // On a network where direct last worked, Relay waits out the head start: a dropped direct socket
  // redials on its own, and a suspended Relay has nothing live to keep, so direct is tried first.
  holdsRelayForDirect(): boolean {
    const state = this.logical.getState()
    if (this.logical.getActivePath() !== 'relay') {
      return state === 'reconnecting' && this.holdRelay()
    }
    if (state !== 'disconnected' || this.dependencies.directUnavailable) {
      return false
    }
    // A failed direct-first probe books the cooldown; Relay should not wait out the rest of the hold.
    if (!this.direct.hysteresis.canProbe(this.dependencies.now())) {
      this.releaseHold()
      return false
    }
    if (!this.holdRelay()) {
      return false
    }
    this.direct.directProbe().probeNow()
    return true
  }

  private holdRelay(): boolean {
    // A fresh direct attempt gets its own hold. The deferred retry belonged to the previous dial.
    if (this.afterGrace) {
      this.cancelTimer()
    }
    if (this.timer) {
      this.holding = true
      return true
    }
    if (
      this.stopped ||
      this.holdSpent ||
      this.directHeadStart !== true ||
      this.dependencies.directUnavailable
    ) {
      return false
    }
    this.startTimer(true)
    return true
  }

  private releaseHold(): void {
    if (this.holding) {
      this.cancelTimer()
      this.holdSpent = true
    }
  }

  // Race only unauthenticated direct progress; healthy LAN and already-failed direct recovery need no extra relay socket.
  arm(): void {
    this.armFrom(null)
  }

  private armFrom(armedAt: number | null): void {
    if (this.stopped) {
      return
    }
    const state = this.logical.getState()
    if (this.timer || (state !== 'connecting' && state !== 'handshaking')) {
      return
    }
    this.startTimer(false, armedAt)
  }

  // A scheduled retry can keep racing direct unless this network now gets a head start.
  retryRace(resume: () => void): boolean {
    const state = this.logical.getState()
    if (
      this.timer ||
      this.armedAt === null ||
      this.logical.getActivePath() === 'relay' ||
      (state !== 'connecting' && state !== 'handshaking')
    ) {
      return false
    }
    // A new network can earn the remaining grace whether its path read landed before this retry or not.
    const reading = this.hasPendingPathRead()
    if (!this.timerWaitsForDirect && (reading || this.directHeadStart)) {
      this.afterGrace = resume
      if (!this.directHeadStart) {
        this.directHeadStart = null
      }
      this.armFrom(this.armedAt)
      return false
    }
    return true
  }

  clear(): void {
    this.holdSpent = false
    this.headStartSpent = false
    this.cancelTimer()
  }

  stop(): void {
    this.stopped = true
    this.pathReadGeneration += 1
    this.clear()
  }

  private async readLastGoodPath(): Promise<void> {
    if (this.stopped) {
      return
    }
    const generation = ++this.pathReadGeneration
    this.pendingPathReadGeneration = generation
    try {
      if (this.pendingRecord) {
        await this.pendingRecord
        if (this.stopped || generation !== this.pathReadGeneration) {
          return
        }
      }
      let directHere: boolean
      try {
        directHere = await this.dependencies.lastGoodPathWasDirectHere(this.hostId)
      } catch {
        if (
          this.stopped ||
          generation !== this.pathReadGeneration ||
          this.directHeadStart !== null
        ) {
          return
        }
        directHere = false
      }
      if (this.stopped || generation !== this.pathReadGeneration) {
        return
      }
      this.directHeadStart = directHere
      // Back on the direct network, direct earns a fresh head start before relay races it again.
      if (directHere) {
        this.headStartSpent = false
      }
      this.reconcileTimer(directHere)
    } finally {
      if (this.pendingPathReadGeneration === generation) {
        this.pendingPathReadGeneration = null
      }
    }
  }

  private reconcileTimer(directHere: boolean): void {
    if (this.timer && this.timerWaitsForDirect !== directHere) {
      const holding = this.holding
      const armedAt = this.armedAt
      const afterGrace = this.afterGrace
      this.cancelTimer()
      if (holding) {
        this.startTimer(true, armedAt)
      } else {
        this.armFrom(armedAt)
      }
      if (this.timer) {
        this.afterGrace = afterGrace
      }
    }
  }

  private hasPendingPathRead(): boolean {
    return (
      this.pendingPathReadGeneration !== null &&
      this.pendingPathReadGeneration === this.pathReadGeneration
    )
  }

  private startTimer(holding: boolean, armedAt: number | null = null): void {
    this.holding = holding
    const waitForDirect =
      this.directHeadStart === true || (this.directHeadStart === null && this.hasPendingPathRead())
    const startedAt = armedAt ?? this.dependencies.now()
    const elapsed = Math.max(0, this.dependencies.now() - startedAt)
    const delayMs = waitForDirect ? Math.max(0, DIRECT_DIAL_GRACE_MS - elapsed) : 0
    this.armedAt = startedAt
    this.timerWaitsForDirect = waitForDirect
    this.timer = this.dependencies.setTimer(() => {
      this.timer = null
      this.holdSpent ||= this.holding
      this.holding = false
      const dial = this.afterGrace ?? this.dialRelay
      this.afterGrace = undefined
      if (!this.stopped && this.logical.getState() !== 'connected') {
        this.headStartSpent = true
        dial()
      }
    }, delayMs)
  }

  private cancelTimer(): void {
    this.afterGrace = undefined
    this.holding = false
    this.armedAt = null
    this.timerWaitsForDirect = false
    if (this.timer) {
      this.dependencies.clearTimer(this.timer)
      this.timer = null
    }
  }

  private persist(path: 'direct' | 'relay'): void {
    const runWrite = (): Promise<void> => {
      if (this.stopped) {
        return Promise.resolve()
      }
      try {
        return Promise.resolve(this.dependencies.recordGoodPath(this.hostId, path))
      } catch {
        return Promise.resolve()
      }
    }
    const write = (this.pendingRecord ? this.pendingRecord.then(runWrite) : runWrite())
      .catch(() => {})
      .finally(() => {
        if (this.pendingRecord === write) {
          this.pendingRecord = null
        }
      })
    this.pendingRecord = write
  }
}
