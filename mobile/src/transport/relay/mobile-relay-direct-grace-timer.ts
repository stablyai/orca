import type { MobileEndpointSupervisorDependencies } from '../connection/mobile-endpoint-supervisor-contract'
import type { StableLogicalRpcClient } from '../connection/stable-logical-rpc-client'
import type { MobileEndpointHysteresis } from '../connection/mobile-endpoint-hysteresis'
import type { DirectReturnProbe } from './mobile-direct-return-probe'

// Give direct a head start, then race relay so a black-holed LAN cannot block recovery for its whole connect deadline.
export const DIRECT_DIAL_GRACE_MS = 2500

type DirectGraceTimerDependencies = Pick<
  MobileEndpointSupervisorDependencies,
  | 'setTimer'
  | 'clearTimer'
  | 'lastGoodPathWasDirectHere'
  | 'recordGoodPath'
  | 'directUnavailable'
  | 'directFallback'
  | 'now'
>

export class MobileRelayDirectGraceTimer {
  private timer: ReturnType<typeof setTimeout> | null = null
  // The pending timer holds Relay back for a direct redial or a direct-first resume.
  private holding = false
  // One hold per outage: once it expires, Relay recovery runs at its own pace until something connects.
  private holdSpent = false
  // Unknown until the path memory is read; the head start is kept meanwhile.
  private directHeadStart: boolean | null = null
  private stopped = false
  // Monotonic counter so a connection, stop, or newer network read wins over an in-flight read.
  private pathReadGeneration = 0
  // Serializes path-memory writes so a refresh reads after the newest connection persists.
  private pendingRecord: Promise<void> | null = null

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

  onNetworkMoved(abortPendingRelay: () => void): void {
    const fallback = this.dependencies.directFallback
    if (!fallback || this.stopped) {
      return
    }
    fallback.onNetworkMoved()
    if (
      this.logical.getActivePath() !== 'relay' &&
      this.logical.getState() !== 'connected' &&
      fallback.deferRelay(this.dialRelay)
    ) {
      abortPendingRelay()
    }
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
    this.persist(reachable ? 'direct' : 'relay')
  }

  // On a network where direct last worked, Relay waits out the head start: a dropped direct socket
  // redials on its own, and a suspended Relay has nothing live to keep, so direct is tried first.
  holdsRelayForDirect(forceReplacement: boolean): boolean {
    const state = this.logical.getState()
    if (this.dependencies.directFallback) {
      if (this.logical.getActivePath() !== 'relay') {
        return this.dependencies.directFallback.deferRelay(this.dialRelay)
      }
      if (
        (state === 'disconnected' || state === 'reconnecting') &&
        this.direct.hysteresis.canProbe(this.dependencies.now())
      ) {
        this.direct.directProbe().probeNow()
        return true
      }
      return false
    }
    if (forceReplacement) {
      return false
    }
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
    if (this.timer) {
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
    if (this.stopped) {
      return
    }
    const state = this.logical.getState()
    if (this.timer || (state !== 'connecting' && state !== 'handshaking')) {
      return
    }
    this.startTimer(false)
  }

  clear(): void {
    this.holdSpent = false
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
      return
    }
    if (this.stopped || generation !== this.pathReadGeneration) {
      return
    }
    const wasImmediate = this.directHeadStart === false
    this.directHeadStart = directHere
    if (this.timer && wasImmediate !== !directHere) {
      const holding = this.holding
      this.cancelTimer()
      if (holding) {
        this.startTimer(true)
      } else {
        this.arm()
      }
    }
  }

  private startTimer(holding: boolean): void {
    this.holding = holding
    this.timer = this.dependencies.setTimer(
      () => {
        this.timer = null
        this.holdSpent ||= this.holding
        this.holding = false
        if (!this.stopped && this.logical.getState() !== 'connected') {
          this.dialRelay()
        }
      },
      this.directHeadStart === false ? 0 : DIRECT_DIAL_GRACE_MS
    )
  }

  private cancelTimer(): void {
    this.holding = false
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
