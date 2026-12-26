// Leaving a live Relay takes 3 consecutive faster direct probes over at least 10 s, so one lucky sample can't flap the path.
const TIMER_SUCCESSES_REQUIRED = 3
const TIMER_OBSERVATION_MS = 10_000
// Once a streak starts, confirm it sooner than the idle cadence so a reachable LAN is adopted within seconds.
const CONFIRMATION_PROBE_INTERVAL_MS = 5_000
// After a live direct session fell back to Relay, stay put this long before trying to return.
const FALLBACK_DWELL_MS = 60_000
// Measured from the last success to the next probe's start, so a slow handshake never ages its own streak;
// room for one blocked tick (5 s + 5 s), not for a trip to the background.
const STREAK_MAX_GAP_MS = 3 * CONFIRMATION_PROBE_INTERVAL_MS
const FAILURE_COOLDOWN_MS = 60_000
// Reachable but not faster: probing again soon would only repeat full dials for the same answer.
const NOT_FASTER_COOLDOWN_MS = 60_000
// Joining a new Wi-Fi network is fresh evidence, so 2 successes 3 s apart are enough.
const ARRIVAL_SUCCESSES_REQUIRED = 2
const ARRIVAL_OBSERVATION_MS = 3_000
const ARRIVAL_DWELL_MS = 60_000

export class MobileEndpointHysteresis {
  private consecutiveDirectSuccesses = 0
  private directObservationStartedAt: number | null = null
  private lastDirectSuccessAt: number | null = null
  private cooldownUntil = 0
  // Only paces probes against a live Relay; a suspended Relay still resumes over a reachable LAN first.
  private notFasterUntil = 0
  // Relay-to-Relay replacements (lease rotation, hedges) are not set here: they say nothing about the direct path.
  private lastFallbackAt = -Infinity
  private arrived = false
  private lastArrivalUpgradeAt = -Infinity

  recordDirectSuccess(now: number, probeStartedAt = now): boolean {
    if (now < this.cooldownUntil) {
      return false
    }
    if (
      this.lastDirectSuccessAt !== null &&
      probeStartedAt - this.lastDirectSuccessAt > STREAK_MAX_GAP_MS
    ) {
      this.resetProgress()
    }
    this.directObservationStartedAt ??= now
    this.lastDirectSuccessAt = now
    this.consecutiveDirectSuccesses += 1
    const observedMs = now - this.directObservationStartedAt
    if (this.arrived) {
      // Arrival waives the fallback dwell: the network that made direct fail is gone.
      const ready =
        this.consecutiveDirectSuccesses >= ARRIVAL_SUCCESSES_REQUIRED &&
        observedMs >= ARRIVAL_OBSERVATION_MS &&
        this.arrivalWaitMs(now) === 0
      this.arrived = !ready
      if (ready) {
        this.lastArrivalUpgradeAt = now
      }
      return ready
    }
    return (
      this.consecutiveDirectSuccesses >= TIMER_SUCCESSES_REQUIRED &&
      observedMs >= TIMER_OBSERVATION_MS &&
      this.fallbackWaitMs(now) === 0
    )
  }

  // Direct answered but was not meaningfully faster than Relay: Relay stays, and so does the probe cadence.
  recordDirectNotFaster(now: number): void {
    this.arrived = false
    this.resetProgress()
    this.notFasterUntil = now + NOT_FASTER_COOLDOWN_MS
  }

  // Background time breaks the run of consecutive samples.
  resetStreak(): void {
    this.resetProgress()
  }

  recordDirectFailure(now: number): void {
    this.arrived = false
    this.resetProgress()
    this.cooldownUntil = now + FAILURE_COOLDOWN_MS
  }

  // A Relay takeover keeps a pending arrival: the network change that caused it is why the relay redialed.
  recordRelayTakeover(now: number, fromLiveDirect: boolean): void {
    if (!fromLiveDirect) {
      return
    }
    this.lastFallbackAt = now
    this.resetProgress()
  }

  recordDirectMigration(): void {
    this.arrived = false
    this.resetProgress()
  }

  // Lasts until the next direct failure or upgrade.
  recordNetworkArrival(): void {
    this.arrived = true
    this.cooldownUntil = 0
    this.notFasterUntil = 0
    this.resetProgress()
  }

  // One arrival upgrade per dwell, so Wi-Fi at the edge of range can't flap the path; a later arrival waits out the rest.
  arrivalWaitMs(now: number): number {
    return Math.max(0, this.lastArrivalUpgradeAt + ARRIVAL_DWELL_MS - now)
  }

  isArrival(): boolean {
    return this.arrived
  }

  canProbe(now: number, againstLiveRelay = false): boolean {
    return now >= this.cooldownUntil && (!againstLiveRelay || now >= this.notFasterUntil)
  }

  nextProbeDelayMs(now: number, idleIntervalMs: number): number {
    if (this.arrived) {
      return Math.max(ARRIVAL_OBSERVATION_MS, this.arrivalWaitMs(now))
    }
    if (this.consecutiveDirectSuccesses === 0) {
      return idleIntervalMs
    }
    return Math.max(CONFIRMATION_PROBE_INTERVAL_MS, this.fallbackWaitMs(now))
  }

  private fallbackWaitMs(now: number): number {
    return Math.max(0, this.lastFallbackAt + FALLBACK_DWELL_MS - now)
  }

  private resetProgress(): void {
    this.consecutiveDirectSuccesses = 0
    this.directObservationStartedAt = null
    this.lastDirectSuccessAt = null
  }
}
