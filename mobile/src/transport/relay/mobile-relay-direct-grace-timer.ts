import type { MobileEndpointSupervisorDependencies } from '../connection/mobile-endpoint-supervisor-contract'
import type { StableLogicalRpcClient } from '../connection/stable-logical-rpc-client'

// Give direct a head start, then race relay so a black-holed LAN cannot block recovery for its whole connect deadline.
const DIRECT_DIAL_GRACE_MS = 2500

type DirectGraceTimerDependencies = Pick<
  MobileEndpointSupervisorDependencies,
  'setTimer' | 'clearTimer' | 'lastGoodPathWasDirectHere' | 'recordGoodPath'
>

export class MobileRelayDirectGraceTimer {
  private timer: ReturnType<typeof setTimeout> | null = null
  // Unknown until the path memory is read; the head start is kept meanwhile.
  private directHeadStart: boolean | null = null
  private stopped = false
  // Monotonic counter so a connection, stop, or newer network read wins over an in-flight read.
  private pathReadGeneration = 0
  // Serializes path-memory writes so a refresh reads after the newest connection persists.
  private pendingRecord: Promise<void> | null = null
  private headStartSpent = false

  constructor(
    private readonly dependencies: DirectGraceTimerDependencies,
    private readonly logical: StableLogicalRpcClient,
    private readonly hostId: string,
    private readonly dialRelay: () => void
  ) {}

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

  // Once direct has had its head start this outage, relay retries run on their own backoff instead of waiting out each direct redial.
  raceUnderway(): boolean {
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

  // Race only unauthenticated direct progress; healthy LAN and already-failed direct recovery need no extra relay socket.
  arm(): void {
    if (this.stopped) {
      return
    }
    const state = this.logical.getState()
    if (this.timer || (state !== 'connecting' && state !== 'handshaking')) {
      return
    }
    this.timer = this.dependencies.setTimer(
      () => {
        this.timer = null
        if (!this.stopped && this.logical.getState() !== 'connected') {
          this.headStartSpent = true
          this.dialRelay()
        }
      },
      this.directHeadStart === false ? 0 : DIRECT_DIAL_GRACE_MS
    )
  }

  clear(): void {
    this.headStartSpent = false
    if (this.timer) {
      this.dependencies.clearTimer(this.timer)
      this.timer = null
    }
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
    // Back on the direct network, direct earns a fresh head start before relay races it again.
    if (directHere) {
      this.headStartSpent = false
    }
    if (this.timer && wasImmediate !== !directHere) {
      this.clear()
      this.arm()
    }
  }
}
