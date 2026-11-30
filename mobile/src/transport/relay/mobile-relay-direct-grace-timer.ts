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
  // Monotonic counter so a connection or newer network change wins over an in-flight storage read.
  private pathReadGeneration = 0
  // Tracks the latest in-flight path write so a refresh reads after it persists.
  private pendingRecord: Promise<void> | null = null

  constructor(
    private readonly dependencies: DirectGraceTimerDependencies,
    private readonly logical: StableLogicalRpcClient,
    private readonly hostId: string,
    private readonly dialRelay: () => void
  ) {}

  // Off the network of the last good direct connection the head start only delays relay, so race from t=0.
  async loadLastGoodPath(): Promise<void> {
    if (this.logical.getState() === 'connected') {
      this.onConnected()
      return
    }
    await this.readLastGoodPath()
  }

  // Leaving or switching networks invalidates the cached head start even while a stale socket still reports connected.
  async refreshLastGoodPath(): Promise<void> {
    await this.readLastGoodPath()
  }

  onConnected(): void {
    this.pathReadGeneration += 1
    this.clear()
    const path = this.logical.getActivePath() === 'relay' ? 'relay' : 'direct'
    this.directHeadStart = path === 'direct'
    const write = Promise.resolve(this.dependencies.recordGoodPath(this.hostId, path))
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
    const state = this.logical.getState()
    if (this.timer || (state !== 'connecting' && state !== 'handshaking')) {
      return
    }
    this.timer = this.dependencies.setTimer(
      () => {
        this.timer = null
        if (this.logical.getState() !== 'connected') {
          this.dialRelay()
        }
      },
      this.directHeadStart === false ? 0 : DIRECT_DIAL_GRACE_MS
    )
  }

  clear(): void {
    if (this.timer) {
      this.dependencies.clearTimer(this.timer)
      this.timer = null
    }
  }

  private async readLastGoodPath(): Promise<void> {
    const generation = ++this.pathReadGeneration
    if (this.pendingRecord) {
      await this.pendingRecord
      if (generation !== this.pathReadGeneration) {
        return
      }
    }
    let directHere: boolean
    try {
      directHere = await this.dependencies.lastGoodPathWasDirectHere(this.hostId)
    } catch {
      return
    }
    // A connection or newer network read settled meanwhile is fresher than this stored record.
    if (generation !== this.pathReadGeneration) {
      return
    }
    const wasImmediate = this.directHeadStart === false
    this.directHeadStart = directHere
    if (this.timer && wasImmediate !== !directHere) {
      this.clear()
      this.arm()
    }
  }
}
