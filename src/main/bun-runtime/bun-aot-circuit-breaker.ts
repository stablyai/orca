import type { ChildProcess } from 'node:child_process'
import { bunAotDaemonKind } from './bun-aot-helper-session-health'
import {
  recordBunAotChildPreReadyFault,
  recordBunAotFallback,
  setBunAotFallbackObserver,
  setBunAotReadyObserver,
  trackBunAotStartupDiagnostic,
  type BunAotHealthRole
} from './bun-aot-runtime-health'
import {
  clearUnprovenScannerStart,
  recordUnprovenScannerStart,
  setScannerHeldOnNode
} from './bun-aot-scanner-slow-start'
import { errorMessage } from '#shared/errors/error-message'

export const FALLBACK_CIRCUIT_BREAKER_THRESHOLD = 2
export const FALLBACK_CIRCUIT_BREAKER_WINDOW_MS = 10 * 60_000

export type BunAotCircuitBreakerOutcome = {
  tripped: boolean
  /** The scanner was only slow, so it alone leaves Bun for this session. */
  scannerSlow?: boolean
  reason: string
  consecutiveFailures: number
}

type BunAotFailure = { at: number; slowStart: boolean }

/**
 * Per-role rolling circuit breaker for desktop Bun AOT helper startups.
 * Validated readiness clears that role's streak; failures outside the rolling window expire.
 */
export class BunAotCircuitBreaker {
  private readonly failures = new Map<BunAotHealthRole, BunAotFailure[]>()
  private scannerProven = false
  private unprovenEarlier = false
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
    if (role === 'scanner') {
      this.scannerProven = true
      this.unprovenEarlier = false
    }
  }

  /** Bun's scanner has started in this session, so a later timeout is the computer being slow. */
  isScannerProven(): boolean {
    return this.scannerProven
  }

  /** An earlier session never saw Bun's scanner start, so a second one like it trips the breaker. */
  noteUnprovenScannerStart(): void {
    this.unprovenEarlier = !this.scannerProven
  }

  hasUnprovenScannerStart(): boolean {
    return this.unprovenEarlier
  }

  recordFailure(role: BunAotHealthRole, failureReason: string): BunAotCircuitBreakerOutcome {
    const reason = `${role}_${failureReason}`
    if (this.tripped) {
      return { tripped: false, reason, consecutiveFailures: this.threshold }
    }
    const now = this.now()
    const recent = (this.failures.get(role) ?? []).filter(({ at }) => now - at <= this.windowMs)
    recent.push({ at: now, slowStart: role === 'scanner' && failureReason === 'ready_timeout' })
    this.failures.set(role, recent)
    if (recent.length < this.threshold) {
      return { tripped: false, reason, consecutiveFailures: recent.length }
    }
    if (recent.every(({ slowStart }) => slowStart) && !this.unprovenEarlier) {
      this.failures.delete(role)
      return { tripped: false, scannerSlow: true, reason, consecutiveFailures: recent.length }
    }
    this.tripped = true
    return { tripped: true, reason, consecutiveFailures: recent.length }
  }

  trip(): void {
    this.tripped = true
  }

  reset(): void {
    this.tripped = false
    this.unprovenEarlier = false
    this.failures.clear()
    setScannerHeldOnNode(false)
  }
}

export function bindBunAotCircuitBreakerObservers(options: {
  breaker: BunAotCircuitBreaker
  userDataPath: string
  appVersion: string
  isActive: () => boolean
  onTrip: (reason: string) => void
}): void {
  setBunAotReadyObserver((role) => {
    if (!options.isActive()) {
      return
    }
    if (role === 'scanner' && options.breaker.hasUnprovenScannerStart()) {
      void clearUnprovenScannerStart(options.userDataPath, options.appVersion)
    }
    options.breaker.recordSuccess(role)
  })
  setBunAotFallbackObserver((role, fallbackReason) => {
    if (!options.isActive() || options.breaker.isTripped()) {
      return
    }
    const outcome = options.breaker.recordFailure(role, fallbackReason)
    if (outcome.tripped) {
      options.onTrip(outcome.reason)
    } else if (outcome.scannerSlow) {
      setScannerHeldOnNode(true)
      if (!options.breaker.isScannerProven()) {
        void recordUnprovenScannerStart(options.userDataPath, options.appVersion)
      }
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
  const message = errorMessage(error)
  // Restrict matching to the primary error line so appended stderr text cannot misclassify exits.
  const primaryLine = message.split(/\r?\n/, 1)[0] ?? message
  if (primaryLine.includes('timed out')) {
    return { reason: 'startup_timeout' }
  }
  const exitMatch = /exited during startup with code (-?\d+)/.exec(primaryLine)
  if (exitMatch) {
    return { reason: 'exit_before_ready', exitCode: Number.parseInt(exitMatch[1], 10) }
  }
  if (primaryLine.includes('identity is incomplete')) {
    return { reason: 'incomplete_ready' }
  }
  if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
    return { reason: `spawn_error_${error.code}` }
  }
  return { reason: 'launch_failed' }
}

export function recordClassifiedDaemonBunAotFallback(
  error: unknown,
  attemptStartedAt: number,
  entryPath: string,
  role: BunAotHealthRole = 'daemon'
): void {
  const classified = classifyDaemonBunAotFailure(error)
  recordBunAotFallback(role, classified.reason, {
    elapsedMs: performance.now() - attemptStartedAt,
    exitCode: classified.exitCode,
    daemonKind: bunAotDaemonKind(entryPath)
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

function classifyScannerPreReadyFault(error: Error): { reason: string; exitCode?: number } {
  const msg = error.message
  if (msg.includes('did not become ready')) {
    return { reason: 'ready_timeout' }
  }
  if (msg.includes('disconnected')) {
    return { reason: 'disconnect_before_ready' }
  }
  if (msg.includes('malformed message')) {
    return { reason: 'malformed_message' }
  }
  const exitMatch = /exited \((-?\d+)\)/.exec(msg)
  if (exitMatch) {
    return { reason: 'exit_before_ready', exitCode: Number.parseInt(exitMatch[1], 10) }
  }
  const code = 'code' in error && typeof error.code === 'string' ? error.code : null
  return { reason: code ? `error_${code}` : 'startup_failed' }
}

/** Records a scanner pre-ready fault once for the breaker, capturing eventual exit code if disconnect fired first. */
export function recordScannerBunAotPreReadyFault(child: ChildProcess, error: Error): void {
  const fault = classifyScannerPreReadyFault(error)
  // Only read child.exitCode for actual disconnect/exit faults; async spawn errors populate negative libuv errnos there.
  const isExitOrDisconnect =
    fault.reason === 'disconnect_before_ready' || fault.reason === 'exit_before_ready'
  const knownExitCode = fault.exitCode ?? (isExitOrDisconnect ? child.exitCode : undefined)
  const waitForExitCode = fault.reason === 'disconnect_before_ready' && knownExitCode === null
  const reason =
    fault.reason === 'disconnect_before_ready' &&
    knownExitCode !== null &&
    knownExitCode !== undefined
      ? 'exit_before_ready'
      : fault.reason
  const recorded = recordBunAotChildPreReadyFault(child, reason, {
    exitCode: knownExitCode,
    deferTelemetry: waitForExitCode
  })
  if (!recorded || !waitForExitCode) {
    return
  }
  let emitted = false
  const emit = (): void => {
    if (emitted) {
      return
    }
    emitted = true
    clearTimeout(exitTimer)
    const code = child.exitCode
    trackBunAotStartupDiagnostic(
      recorded.role,
      code !== null ? 'exit_before_ready' : 'disconnect_before_ready',
      {
        elapsedMs: recorded.elapsedMs,
        exitCode: code,
        enrollment: recorded.enrollment,
        runtimeMode: recorded.runtimeMode
      }
    )
  }
  child.once('close', emit)
  const exitTimer = setTimeout(emit, 250)
  exitTimer.unref?.()
}
