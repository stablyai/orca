// A host's distance to its cell moves on the scale of a rehome, not a heartbeat,
// so a short window is enough to ride out one stalled ping.
const CONTROL_RTT_WINDOW = 8
const CONTROL_RTT_LOG_SAMPLE_THRESHOLD = 4
const CONTROL_RTT_LOG_INTERVAL_MS = 60 * 60 * 1000

// What one host's pings and pongs say about its control.
export class ControlLiveness {
  // The `t` of the ping still waiting for its echo; null once one has answered it.
  private pendingPingAt: number | null = null
  private readonly rttSamplesMs: number[] = []
  private rttLoggedAt: number | null = null

  constructor(private lastPongAt: number) {}

  get pingOutstanding(): boolean {
    return this.pendingPingAt !== null
  }

  get latestRttMs(): number | null {
    return this.rttSamplesMs.at(-1) ?? null
  }

  msSinceLastPong(now: number): number {
    return now - this.lastPongAt
  }

  // A rebound control starts alive; its predecessor's ping will never be answered.
  restart(now: number): void {
    this.lastPongAt = now
    this.pendingPingAt = null
  }

  pinged(at: number): void {
    this.pendingPingAt = at
  }

  ponged(at: number): void {
    this.lastPongAt = at
  }

  // Time only outstanding ping echoes, once per ping; superseded pongs still prove liveness but cannot flood samples/logs.
  answerPing(echoedPingAt: unknown): echoedPingAt is number {
    if (typeof echoedPingAt !== 'number' || echoedPingAt !== this.pendingPingAt) {
      return false
    }
    this.pendingPingAt = null
    return true
  }

  // Returns the window's samples when they are worth a log line now, and counts that line as written.
  addRttSample(rttMs: number, now: number): number[] | null {
    this.rttSamplesMs.push(rttMs)
    if (this.rttSamplesMs.length > CONTROL_RTT_WINDOW) {
      this.rttSamplesMs.shift()
    }
    if (this.rttSamplesMs.length < CONTROL_RTT_LOG_SAMPLE_THRESHOLD) {
      return null
    }
    if (this.rttLoggedAt !== null && now - this.rttLoggedAt < CONTROL_RTT_LOG_INTERVAL_MS) {
      return null
    }
    this.rttLoggedAt = now
    return [...this.rttSamplesMs]
  }
}
