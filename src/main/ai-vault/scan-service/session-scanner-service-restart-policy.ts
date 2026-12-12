const AI_VAULT_SERVICE_FAULT_WINDOW_MS = 60_000
const AI_VAULT_SERVICE_RESTART_DELAYS_MS = [250, 1_000, 5_000] as const
// Escalate cooldown across chronic fault storms while decaying back after sustained quiet periods.
const AI_VAULT_SERVICE_CIRCUIT_COOLDOWNS_MS = [
  60_000,
  5 * 60_000,
  15 * 60_000,
  60 * 60_000
] as const

export class AiVaultServiceRestartPolicy {
  private faults: number[] = []
  private circuitTrips = 0
  private lastCircuitTripAt = 0
  private lastCooldownMs = 0
  private circuitUntil = 0
  private timer: NodeJS.Timeout | null = null

  constructor(private readonly now: () => number = Date.now) {}

  // Open-circuit cooldowns must fail fast via startError() rather than holding requests queued.
  get restartScheduled(): boolean {
    return this.timer !== null && this.now() >= this.circuitUntil
  }

  clearCircuit(): void {
    this.circuitUntil = 0
    this.circuitTrips = 0
    this.lastCircuitTripAt = 0
    this.lastCooldownMs = 0
    this.faults = []
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  startError(): Error | null {
    return this.now() < this.circuitUntil
      ? new Error('AI Vault service restart circuit is open.')
      : null
  }

  recordFault(restart: () => void): void {
    const now = this.now()
    this.faults = [
      ...this.faults.filter((time) => now - time < AI_VAULT_SERVICE_FAULT_WINDOW_MS),
      now
    ]
    if (this.faults.length >= 3) {
      const quietDecayMs = Math.max(2 * this.lastCooldownMs, AI_VAULT_SERVICE_FAULT_WINDOW_MS)
      if (this.circuitTrips > 0 && now - this.lastCircuitTripAt >= quietDecayMs) {
        this.circuitTrips = 0
      }
      const cooldownMs =
        AI_VAULT_SERVICE_CIRCUIT_COOLDOWNS_MS[
          Math.min(this.circuitTrips, AI_VAULT_SERVICE_CIRCUIT_COOLDOWNS_MS.length - 1)
        ]
      this.circuitTrips += 1
      this.lastCircuitTripAt = now
      this.lastCooldownMs = cooldownMs
      this.circuitUntil = now + cooldownMs
    }
    const delay = AI_VAULT_SERVICE_RESTART_DELAYS_MS[Math.min(this.faults.length - 1, 2)]
    this.scheduleRestart(Math.max(delay, this.circuitUntil - now), restart)
  }

  private scheduleRestart(delayMs: number, restart: () => void): void {
    // Replace pending timers so dispose() can still cancel every restart.
    if (this.timer) {
      clearTimeout(this.timer)
    }
    this.timer = setTimeout(() => {
      this.timer = null
      const remaining = this.circuitUntil - this.now()
      if (remaining > 0) {
        this.scheduleRestart(remaining, restart)
        return
      }
      restart()
    }, delayMs)
    this.timer.unref?.()
  }

  dispose(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }
}
