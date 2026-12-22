import {
  recordBunAotFallback,
  setBunAotFallbackObserver,
  setBunAotReadyObserver,
  type BunAotHealthRole
} from './bun-aot-runtime-health'

export const FALLBACK_CIRCUIT_BREAKER_THRESHOLD = 2
export const FALLBACK_CIRCUIT_BREAKER_WINDOW_MS = 10 * 60_000

type RoleFailureWindow = {
  count: number
  windowStartMs: number
}

export type BunAotCircuitBreakerOutcome = {
  tripped: boolean
  reason: string
  consecutiveFailures: number
}

/**
 * Per-role rolling circuit breaker for desktop Bun AOT helper startups.
 * Validated readiness clears that role's streak; failures outside the rolling window expire.
 */
export class BunAotCircuitBreaker {
  private readonly failures = new Map<BunAotHealthRole, RoleFailureWindow>()
  private tripped: boolean
  private readonly threshold: number
  private readonly windowMs: number
  private readonly now: () => number

  constructor(options?: {
    tripped?: boolean
    threshold?: number
    windowMs?: number
    now?: () => number
  }) {
    this.tripped = options?.tripped === true
    this.threshold = options?.threshold ?? FALLBACK_CIRCUIT_BREAKER_THRESHOLD
    this.windowMs = options?.windowMs ?? FALLBACK_CIRCUIT_BREAKER_WINDOW_MS
    this.now = options?.now ?? Date.now
  }

  isTripped(): boolean {
    return this.tripped
  }

  recordSuccess(role: BunAotHealthRole): void {
    this.failures.delete(role)
  }

  recordFailure(role: BunAotHealthRole, failureReason: string): BunAotCircuitBreakerOutcome {
    const reason = `${role}_${failureReason}`
    if (this.tripped) {
      return { tripped: false, reason, consecutiveFailures: this.threshold }
    }
    const now = this.now()
    const current = this.failures.get(role)
    const withinWindow = current !== undefined && now - current.windowStartMs <= this.windowMs
    const nextCount = withinWindow ? current.count + 1 : 1
    this.failures.set(role, {
      count: nextCount,
      windowStartMs: withinWindow ? current.windowStartMs : now
    })
    if (nextCount < this.threshold) {
      return { tripped: false, reason, consecutiveFailures: nextCount }
    }
    this.tripped = true
    return { tripped: true, reason, consecutiveFailures: nextCount }
  }

  trip(): void {
    this.tripped = true
  }

  reset(): void {
    this.tripped = false
    this.failures.clear()
  }
}

export function bindBunAotCircuitBreakerObservers(options: {
  breaker: BunAotCircuitBreaker
  isActive: () => boolean
  onTrip: (reason: string) => void
}): void {
  setBunAotReadyObserver((role) => {
    if (options.isActive()) {
      options.breaker.recordSuccess(role)
    }
  })
  setBunAotFallbackObserver((role, fallbackReason) => {
    if (!options.isActive() || options.breaker.isTripped()) {
      return
    }
    const outcome = options.breaker.recordFailure(role, fallbackReason)
    if (outcome.tripped) {
      options.onTrip(outcome.reason)
    }
  })
}

export function clearBunAotCircuitBreakerObservers(): void {
  setBunAotReadyObserver(null)
  setBunAotFallbackObserver(null)
}

export function classifyDaemonBunAotFailure(error: unknown): {
  reason: string
  exitCode?: number
} {
  const message = error instanceof Error ? error.message : String(error)
  if (message.includes('timed out')) {
    return { reason: 'startup_timeout' }
  }
  const exitMatch = /exited during startup with code (-?\d+)/.exec(message)
  if (exitMatch) {
    return { reason: 'exit_before_ready', exitCode: Number.parseInt(exitMatch[1], 10) }
  }
  if (message.includes('identity is incomplete')) {
    return { reason: 'incomplete_ready' }
  }
  if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
    return { reason: `spawn_error_${error.code}` }
  }
  return { reason: 'launch_failed' }
}

export function recordClassifiedDaemonBunAotFallback(
  error: unknown,
  attemptStartedAt: number
): void {
  const classified = classifyDaemonBunAotFailure(error)
  recordBunAotFallback('daemon', classified.reason, {
    elapsedMs: performance.now() - attemptStartedAt,
    exitCode: classified.exitCode
  })
}

export function classifyBackendStartupError(error: unknown, aborted: boolean): string {
  if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
    return error.code
  }
  if (error instanceof Error && error.name === 'ZodError') {
    return 'bootstrap_invalid'
  }
  if (error instanceof Error && error.message.includes('contract is unsupported')) {
    return 'contract_unsupported'
  }
  return aborted ? 'startup_aborted' : 'startup_exception'
}
